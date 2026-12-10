import { spawn } from "node:child_process";
import { lstatSync } from "node:fs";
import { open, readdir, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { basename, isWorktreePath } from "./project.js";

/**
 * Known project folders, for starting new sessions from the deck.
 *
 * Folders Claude Code has been used in: the keys of `projects` in ~/.claude.json, and the `cwd` recorded in the
 * transcripts under ~/.claude/projects/<path with every non-alphanumeric as "-"> (sessions started from the desktop
 * app are only there). How recently a folder was used is its transcript folder's time. Worktrees, temp and app-data
 * folders are left out. ~/.deckard/projects.json can pin, hide and add folders, and set the launch command:
 *
 *   { "pinned": ["X:/git/deckard"], "hidden": ["X:/old"], "launch": ["wt.exe", "-w", "0", "nt", "-d", "{dir}", "claude"] }
 */

export type KnownProject = { path: string; name: string; parent: string; lastUsed: number; pinned: boolean };

export type CatalogConfig = { pinned?: string[]; hidden?: string[]; launch?: string[] };

const HOME = os.homedir();
export const CATALOG_CONFIG = path.join(HOME, ".deckard", "projects.json");
const MAX_PROJECTS = 60;

export class ProjectCatalog {
	#projects: KnownProject[] = [];
	#config: CatalogConfig = {};
	#refreshing: Promise<void> | undefined;
	/** Transcript folder name -> the folder its sessions ran in (it never changes). */
	readonly #cwdOf = new Map<string, string | null>();

	constructor(
		private readonly log: (msg: string) => void = () => {},
		private readonly files = { claudeJson: path.join(HOME, ".claude.json"), transcripts: path.join(HOME, ".claude", "projects"), config: CATALOG_CONFIG },
		private readonly noiseEnv = defaultEnv(),
	) {}

	list(): KnownProject[] {
		return this.#projects;
	}

	get config(): CatalogConfig {
		return this.#config;
	}

	refresh(): Promise<void> {
		this.#refreshing ??= this.#refresh()
			.catch((e) => this.log(`projects: refresh failed: ${e}`))
			.finally(() => (this.#refreshing = undefined));
		return this.#refreshing;
	}

	async #refresh(): Promise<void> {
		this.#config = await readJson<CatalogConfig>(this.files.config).then((c) => c ?? {});
		const known = Object.keys((await readJson<{ projects?: Record<string, unknown> }>(this.files.claudeJson))?.projects ?? {});
		const candidates = [...(this.#config.pinned ?? []), ...known, ...(await this.#fromTranscripts(new Set(known.map(encodeProjectDir))))];
		const out = new Map<string, KnownProject>();
		const pinned = new Set((this.#config.pinned ?? []).map(norm));
		const hidden = new Set((this.#config.hidden ?? []).map(norm));
		for (const p of candidates) {
			const key = norm(p);
			if (out.has(key) || hidden.has(key)) continue;
			if (!pinned.has(key) && isNoise(p, this.noiseEnv)) continue;
			if (!(await isDir(p))) continue;
			const lastUsed = await stat(path.join(this.files.transcripts, encodeProjectDir(p))).then(
				(s) => s.mtimeMs,
				() => 0,
			);
			const abs = path.resolve(p);
			out.set(key, { path: abs, name: basename(abs) || abs, parent: path.dirname(abs), lastUsed, pinned: pinned.has(key) });
		}
		this.#projects = sortProjects([...out.values()]).slice(0, MAX_PROJECTS);
	}

	/** Folders of transcript folders not already covered by ~/.claude.json, most recent first. */
	async #fromTranscripts(covered: Set<string>): Promise<string[]> {
		const dirs = await readdir(this.files.transcripts, { withFileTypes: true }).catch(() => []);
		const found: { cwd: string; t: number }[] = [];
		for (const d of dirs) {
			if (!d.isDirectory() || covered.has(d.name)) continue;
			const dir = path.join(this.files.transcripts, d.name);
			if (!this.#cwdOf.has(d.name)) this.#cwdOf.set(d.name, await cwdOfTranscripts(dir));
			const cwd = this.#cwdOf.get(d.name);
			// The cwd must encode to this folder's name: a session that changed folders is not evidence of a project.
			if (cwd && encodeProjectDir(cwd) === d.name) found.push({ cwd, t: (await stat(dir)).mtimeMs });
		}
		return found.sort((a, b) => b.t - a.t).slice(0, MAX_PROJECTS * 2).map((x) => x.cwd);
	}
}

/** The working folder recorded in the newest transcript of a ~/.claude/projects folder. */
async function cwdOfTranscripts(dir: string): Promise<string | null> {
	try {
		const files = (await readdir(dir)).filter((f) => f.endsWith(".jsonl"));
		const withTime = await Promise.all(files.map(async (f) => ({ f, t: (await stat(path.join(dir, f))).mtimeMs })));
		for (const { f } of withTime.sort((a, b) => b.t - a.t).slice(0, 3)) {
			const fh = await open(path.join(dir, f), "r");
			try {
				const buf = Buffer.alloc(128 * 1024);
				const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
				const m = /"cwd":("(?:[^"\\]|\\.)*")/.exec(buf.toString("utf8", 0, bytesRead));
				if (m) return JSON.parse(m[1]) as string;
			} finally {
				await fh.close();
			}
		}
	} catch {
		// Unreadable: skip it.
	}
	return null;
}

/** Pinned first, in their configured order; then the most recently used. */
export function sortProjects(list: KnownProject[]): KnownProject[] {
	const pinned = list.filter((p) => p.pinned);
	const rest = list.filter((p) => !p.pinned).sort((a, b) => b.lastUsed - a.lastUsed || a.name.localeCompare(b.name));
	return [...pinned, ...rest];
}

/** Claude Code's transcript folder name for a project path. */
export function encodeProjectDir(p: string): string {
	return p.replace(/[^a-zA-Z0-9]/g, "-");
}

/** Worktrees, scratch and temp folders: places sessions ran in, not projects to start new ones in. */
export function isNoise(p: string, env: { tmp?: string; appData?: string; localAppData?: string } = defaultEnv()): boolean {
	if (isWorktreePath(p)) return true;
	const n = norm(p);
	return [env.tmp, env.appData, env.localAppData].some((root) => !!root && (n === norm(root) || n.startsWith(norm(root) + "/")));
}

function defaultEnv() {
	return { tmp: os.tmpdir(), appData: process.env.APPDATA, localAppData: process.env.LOCALAPPDATA };
}

function norm(p: string): string {
	const r = path.resolve(p).replace(/\\/g, "/").replace(/\/+$/, "");
	return process.platform === "win32" ? r.toLowerCase() : r;
}

/** True if `child` is `dir` or inside it. */
export function isInside(child: string, dir: string): boolean {
	const c = norm(child);
	const d = norm(dir);
	return c === d || c.startsWith(d + "/");
}

/**
 * The command that starts a new session in `dir`: the configured one ({dir} replaced), else a new tab in the most
 * recent Windows Terminal window, else a new console window. Undefined when there is no way to start one.
 * `extra` goes after `claude` (e.g. `--resume <id>`); with a configured command, at its end.
 */
export function launchCommand(dir: string, config: CatalogConfig = {}, platform = process.platform, hasWt = wtAvailable(), extra: string[] = []): { file: string; args: string[] } | undefined {
	if (config.launch?.length) {
		const [file, ...args] = config.launch.map((a) => a.replaceAll("{dir}", dir));
		return { file, args: [...args, ...extra] };
	}
	if (platform !== "win32") return undefined;
	// Windows Terminal treats ";" as a command separator, also inside a path.
	if (hasWt) return { file: "wt.exe", args: ["-w", "0", "nt", "-d", dir.replaceAll(";", "\\;"), "claude", ...extra] };
	// Passed verbatim (see launchSession): cmd's own quoting, and Windows paths cannot contain quotes.
	return { file: "cmd.exe", args: ["/c", "start", '""', "/D", `"${dir}"`, "cmd", "/k", "claude", ...extra] };
}

/** True when new sessions open as Windows Terminal tabs (the default on Windows, or a configured wt command). */
export function launchesInWindowsTerminal(config: CatalogConfig = {}, platform = process.platform, hasWt = wtAvailable()): boolean {
	const cmd = launchCommand(".", config, platform, hasWt);
	return !!cmd && /^wt(\.exe)?$/i.test(path.basename(cmd.file));
}

function wtAvailable(): boolean {
	return !!wtPath();
}

/**
 * Windows Terminal's wt.exe: an app execution alias in WindowsApps. Following the alias fails (EACCES), so
 * existsSync says it is not there; lstat looks at the alias itself.
 */
function wtPath(): string | undefined {
	const local = process.env.LOCALAPPDATA;
	if (!local) return undefined;
	const p = path.join(local, "Microsoft", "WindowsApps", "wt.exe");
	return lstatSync(p, { throwIfNoEntry: false }) ? p : undefined;
}

/** Start a new Claude Code session in a project folder. */
export function launchSession(project: KnownProject, config: CatalogConfig, log: (msg: string) => void): Promise<boolean> {
	return launchIn(project.path, [], config, log);
}

/** Resume a past session (`claude --resume <id>`) in the folder it ran in. */
export function resumeSession(past: { id: string; cwd: string }, config: CatalogConfig, log: (msg: string) => void): Promise<boolean> {
	// The id ends up on a command line (verbatim for cmd.exe): only a real session id.
	if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(past.id)) return Promise.resolve(false);
	return launchIn(past.cwd, ["--resume", past.id], config, log);
}

async function launchIn(dir: string, extra: string[], config: CatalogConfig, log: (msg: string) => void): Promise<boolean> {
	if (!(await isDir(dir))) return false;
	const cmd = launchCommand(dir, config, process.platform, wtAvailable(), extra);
	if (!cmd) return false;
	return new Promise((resolve) => {
		const env: NodeJS.ProcessEnv = { ...process.env };
		// The plugin may itself have been started from a Claude Code session (development).
		delete env.CLAUDECODE;
		delete env.CLAUDE_CODE_ENTRYPOINT;
		// The alias by its full path: WindowsApps may not be on the PATH Stream Deck gives its plugins.
		const file = cmd.file === "wt.exe" ? (wtPath() ?? cmd.file) : cmd.file;
		const child = spawn(file, cmd.args, { cwd: dir, env, detached: true, stdio: "ignore", windowsVerbatimArguments: cmd.file === "cmd.exe" });
		child.once("error", (e) => {
			log(`launch failed in ${dir}: ${e.message}`);
			resolve(false);
		});
		child.once("spawn", () => {
			log(`launched ${extra.length ? `claude ${extra.join(" ")}` : "a session"} in ${dir}`);
			child.unref();
			resolve(true);
		});
	});
}

async function isDir(p: string): Promise<boolean> {
	return stat(p).then(
		(s) => s.isDirectory(),
		() => false,
	);
}

async function readJson<T>(file: string): Promise<T | undefined> {
	try {
		return JSON.parse(await readFile(file, "utf8")) as T;
	} catch {
		return undefined;
	}
}
