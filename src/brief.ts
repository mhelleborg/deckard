import { spawn as nodeSpawn } from "node:child_process";
import { mkdir, readdir, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Session, SessionStore } from "./sessions.js";

/**
 * Session briefs: an HTML walkthrough of what a session has done, its state, and what it plans next.
 *
 * Written by a fork of the session (`claude -p --resume <id> --fork-session`), so the fork has everything the session
 * knows, its reasoning included, while the session itself is untouched and can keep working. The fork is read-only,
 * is not saved as a session, and does not run the Deckard hook (it would show up on the deck).
 */

export const BRIEF_DIR = path.join(os.homedir(), ".deckard", "briefs");
const TIMEOUT_MS = 10 * 60_000;
const KEEP_DAYS = 14;

export const BRIEF_PROMPT = `You are briefing the person who owns this session. They have not been watching it.
This is a read-only fork of the session: the original keeps going. Do not change any files.

Reply with ONE self-contained HTML document and nothing else (no prose before or after, no code fences).
Inline all CSS and JS; no external resources, fonts, images or network requests. It must work offline from a file.
Aim for a page they understand in two minutes and can drill into where they want.

Structure, in this order:
1. Needs you (only if there is anything): decisions, open questions, risks, things you are blocked on.
   Put it at the very top, visually prominent.
2. Goal: what they asked for, in their words (quote them), and how you understood it. Call out every place you
   deviated, assumed, or narrowed the scope.
3. Done so far: changes grouped by purpose, not by file. One line on why for each, then a collapsible <details>
   with the relevant diff, command or output (escaped, monospace, trimmed to what matters).
4. State: what is verified (which tests or checks ran, with results) and what is not. Be plain about gaps.
5. Next: the steps you intend to take, in order, and what each depends on.

Style: clean, readable, light and dark mode via prefers-color-scheme, a short sticky table of contents, a one-line
status summary under the title. Be concrete and honest. Do not pad, do not praise the work, do not invent results:
if you did not run or check something, say so. You may use Read, Grep, Glob and git (diff, status, log, show) to
confirm details.`;

export type BriefStatus = "running" | "ready" | "failed";

export type Brief = {
	status: BriefStatus;
	startedAt: number;
	finishedAt?: number;
	file?: string;
	/** The user has opened this brief. */
	seen: boolean;
	/** The session has moved on since the brief was written. */
	stale?: boolean;
	/** Transcript size when the fork started, to tell when the session has moved on. */
	transcriptSize?: number;
	error?: string;
};

export type BriefOutcome = "opened" | "started" | "busy" | "unavailable";

type Spawn = typeof nodeSpawn;

export type BriefDeps = {
	store: SessionStore;
	/** Open a written brief (in the default browser). */
	open(file: string): Promise<void>;
	log(msg: string): void;
	spawn?: Spawn;
	/** Command used to run Claude Code. */
	claude?: string;
	/** Where briefs are written (default ~/.deckard/briefs). */
	dir?: string;
};

export class BriefRunner {
	readonly #running = new Map<string, { kill(): void }>();

	constructor(private readonly deps: BriefDeps) {}

	/**
	 * The deck's Brief key: open the current brief, or write a new one. A new one is written when there is none,
	 * the last one failed, the session has moved on since a brief that was already read, or `force` is set.
	 */
	async request(session: Session, force = false): Promise<BriefOutcome> {
		const b = session.brief;
		if (b?.status === "running") return "busy";
		if (!force && b?.status === "ready" && b.file && (!b.stale || !b.seen)) {
			await this.openBrief(session);
			return "opened";
		}
		return this.start(session) ? "started" : "unavailable";
	}

	async openBrief(session: Session): Promise<void> {
		const file = session.brief?.file;
		if (!file) return;
		await this.deps.open(file);
		this.deps.store.setBrief(session.id, { ...session.brief!, seen: true });
	}

	start(session: Session): boolean {
		if (!session.cwd || this.#running.has(session.id)) return false;
		const { store, log } = this.deps;
		const spawn = this.deps.spawn ?? nodeSpawn;
		const startedAt = Date.now();
		const previous = session.brief;

		void transcriptSize(session.transcriptPath).then((size) => {
			const cur = store.get(session.id)?.brief;
			if (cur?.status === "running" && cur.startedAt === startedAt) store.setBrief(session.id, { ...cur, transcriptSize: size });
		});
		store.setBrief(session.id, { status: "running", startedAt, seen: false });
		log(`brief: forking ${session.id}`);

		const env: NodeJS.ProcessEnv = { ...process.env, DECKARD_HOOK: "off" };
		// Started from inside Claude Code (tests, dev): these would mark the fork as a child session.
		delete env.CLAUDECODE;
		delete env.CLAUDE_CODE_ENTRYPOINT;
		delete env.CLAUDE_CODE_CHILD_SESSION;

		const child = spawn(this.deps.claude ?? (process.platform === "win32" ? "claude.exe" : "claude"), briefArgs(session.id), { cwd: session.cwd, env, windowsHide: true });
		this.#running.set(session.id, child);
		let out = "";
		let err = "";
		child.stdout?.setEncoding("utf8").on("data", (d: string) => (out += d));
		child.stderr?.setEncoding("utf8").on("data", (d: string) => (err = (err + d).slice(-2000)));
		child.stdin?.end(BRIEF_PROMPT);
		const timer = setTimeout(() => child.kill(), TIMEOUT_MS);

		const finish = async (error?: string) => {
			clearTimeout(timer);
			if (!this.#running.has(session.id)) return;
			this.#running.delete(session.id);
			const cur = store.get(session.id)?.brief;
			if (!store.get(session.id) || cur?.startedAt !== startedAt) return; // Session gone, or superseded.
			try {
				if (error) throw new Error(error);
				const html = extractHtml(parseResult(out));
				const dir = this.deps.dir ?? BRIEF_DIR;
				await mkdir(dir, { recursive: true });
				const file = path.join(dir, `${safeName(session.id)}-${startedAt}.html`);
				await writeFile(file, html, "utf8");
				store.setBrief(session.id, { ...cur, status: "ready", finishedAt: Date.now(), file, seen: false, stale: false });
				log(`brief: ready for ${session.id} (${Math.round((Date.now() - startedAt) / 1000)} s)`);
			} catch (e) {
				log(`brief: failed for ${session.id}: ${e} ${err.trim()}`);
				// Keep the previous brief around if there was one: it is still worth opening.
				store.setBrief(
					session.id,
					previous?.status === "ready"
						? { ...previous, stale: true }
						: { status: "failed", startedAt, finishedAt: Date.now(), seen: false, error: String(e instanceof Error ? e.message : e) },
				);
			}
		};
		child.on("error", (e) => void finish(`could not start claude: ${e.message}`));
		child.on("close", (code) => void finish(code === 0 ? undefined : `claude exited with ${code}`));
		return true;
	}

	/** Mark briefs stale once their session has moved on (the transcript grew). */
	async refreshStale(): Promise<void> {
		for (const s of this.deps.store.list()) {
			const b = s.brief;
			if (b?.status !== "ready" || b.stale || b.transcriptSize === undefined) continue;
			const size = await transcriptSize(s.transcriptPath);
			if (size !== undefined && size > b.transcriptSize) this.deps.store.setBrief(s.id, { ...b, stale: true });
		}
	}

	stopAll(): void {
		for (const c of this.#running.values()) c.kill();
		this.#running.clear();
	}
}

export function briefArgs(sessionId: string): string[] {
	return [
		"-p",
		"--resume",
		sessionId,
		"--fork-session",
		"--no-session-persistence",
		"--output-format",
		"json",
		"--strict-mcp-config",
		"--tools",
		"Read,Grep,Glob,Bash",
		"--allowedTools",
		"Read",
		"Grep",
		"Glob",
		"Bash(git diff:*)",
		"Bash(git status:*)",
		"Bash(git log:*)",
		"Bash(git show:*)",
		"--permission-mode",
		"dontAsk",
	];
}

/** The final message from `claude -p --output-format json`. */
export function parseResult(stdout: string): string {
	const line = stdout.trim().split(/\r?\n/).reverse().find((l) => l.startsWith("{"));
	if (!line) throw new Error("no result from claude");
	const r = JSON.parse(line) as { result?: string; is_error?: boolean; subtype?: string };
	if (r.is_error || typeof r.result !== "string") throw new Error(`claude reported ${r.subtype ?? "an error"}: ${String(r.result ?? "").slice(0, 200)}`);
	return r.result;
}

/** Pull the HTML document out of the reply, and lock it down so it cannot reach the network. */
export function extractHtml(reply: string): string {
	const start = reply.search(/<!doctype html|<html[\s>]/i);
	const end = reply.toLowerCase().lastIndexOf("</html>");
	let html: string;
	if (start >= 0 && end > start) html = reply.slice(start, end + "</html>".length);
	else if (start >= 0) html = reply.slice(start);
	else {
		if (!reply.trim()) throw new Error("empty brief");
		html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Brief</title></head><body><pre style="white-space:pre-wrap;font:14px/1.5 system-ui">${escapeHtml(reply)}</pre></body></html>`;
	}
	const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:">`;
	return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => `${m}${csp}`) : html.replace(/<html[^>]*>/i, (m) => `${m}<head>${csp}</head>`);
}

/** Remove briefs older than two weeks. */
export async function pruneBriefs(now = Date.now()): Promise<void> {
	let names: string[];
	try {
		names = await readdir(BRIEF_DIR);
	} catch {
		return;
	}
	for (const n of names.filter((x) => x.endsWith(".html"))) {
		const file = path.join(BRIEF_DIR, n);
		try {
			if (now - (await stat(file)).mtimeMs > KEEP_DAYS * 86_400_000) await unlink(file);
		} catch {
			// Gone or locked: leave it.
		}
	}
}

async function transcriptSize(file?: string): Promise<number | undefined> {
	if (!file) return undefined;
	try {
		return (await stat(file)).size;
	} catch {
		return undefined;
	}
}

function safeName(id: string): string {
	return id.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function escapeHtml(s: string): string {
	return s.replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]!);
}
