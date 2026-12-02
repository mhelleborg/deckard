import { open, readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isNoise } from "./catalog.js";
import { projectOf } from "./project.js";

/**
 * Past Claude Code sessions that can be resumed (`claude --resume <id>`), read from the transcripts under
 * ~/.claude/projects/<folder>/<session id>.jsonl. Only the start (folder, first prompt) and the end (latest title) of
 * each transcript are read, and a file is read again only when it has changed.
 */

export type PastSession = {
	id: string;
	cwd: string;
	project: string;
	worktree?: string;
	/** The session's title (set with /rename, else Claude Code's own), else its first prompt. */
	title: string;
	lastUsed: number;
};

const MAX_SESSIONS = 120;
const HEAD_BYTES = 256 * 1024;
const TAIL_BYTES = 256 * 1024;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isSessionId(id: string): boolean {
	return SESSION_ID.test(id);
}

export class SessionHistory {
	#sessions: PastSession[] = [];
	#refreshing: Promise<void> | undefined;
	/** Transcript file -> what was read from it, and at which modification time. */
	readonly #cache = new Map<string, { mtime: number; info: PastSession | null }>();

	constructor(
		private readonly log: (msg: string) => void = () => {},
		private readonly transcripts = path.join(os.homedir(), ".claude", "projects"),
		private readonly noiseEnv?: { tmp?: string; appData?: string; localAppData?: string },
	) {}

	/** Most recently used first. */
	list(): PastSession[] {
		return this.#sessions;
	}

	refresh(): Promise<void> {
		this.#refreshing ??= this.#refresh()
			.catch((e) => this.log(`history: refresh failed: ${e}`))
			.finally(() => (this.#refreshing = undefined));
		return this.#refreshing;
	}

	async #refresh(): Promise<void> {
		const files: { file: string; mtime: number }[] = [];
		for (const d of await readdir(this.transcripts, { withFileTypes: true }).catch(() => [])) {
			if (!d.isDirectory()) continue;
			const dir = path.join(this.transcripts, d.name);
			for (const f of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
				if (!f.isFile() || !f.name.endsWith(".jsonl") || !isSessionId(f.name.slice(0, -6))) continue;
				const file = path.join(dir, f.name);
				const mtime = await stat(file).then(
					(s) => s.mtimeMs,
					() => 0,
				);
				if (mtime) files.push({ file, mtime });
			}
		}
		files.sort((a, b) => b.mtime - a.mtime);
		const out: PastSession[] = [];
		const seen = new Set<string>();
		for (const { file, mtime } of files) {
			if (out.length >= MAX_SESSIONS) break;
			let entry = this.#cache.get(file);
			if (entry?.mtime !== mtime) {
				entry = { mtime, info: await readPastSession(file, mtime) };
				this.#cache.set(file, entry);
			}
			const info = entry.info;
			if (!info || seen.has(info.id)) continue;
			// Scratch and temp folders (test runs, app internals) are not sessions to come back to; worktrees are.
			if (isNoise(info.cwd, this.noiseEnv) && !info.worktree) continue;
			seen.add(info.id);
			out.push(info);
		}
		const keep = new Set(files.map((f) => f.file));
		for (const f of this.#cache.keys()) if (!keep.has(f)) this.#cache.delete(f);
		this.#sessions = out;
	}
}

/** Folder, title and first prompt of one transcript; null if it has no conversation (nothing to resume). */
export async function readPastSession(file: string, mtime: number): Promise<PastSession | null> {
	const id = path.basename(file, ".jsonl");
	let head = "";
	let tail = "";
	try {
		const fh = await open(file, "r");
		try {
			const { size } = await fh.stat();
			const hbuf = Buffer.alloc(Math.min(size, HEAD_BYTES));
			await fh.read(hbuf, 0, hbuf.length, 0);
			head = hbuf.toString("utf8");
			if (size > HEAD_BYTES) {
				const len = Math.min(size - HEAD_BYTES, TAIL_BYTES);
				const tbuf = Buffer.alloc(len);
				await fh.read(tbuf, 0, len, size - len);
				tail = tbuf.toString("utf8");
			}
		} finally {
			await fh.close();
		}
	} catch {
		return null;
	}
	const parsed = parseTranscript(head, tail);
	if (!parsed) return null;
	return { id, cwd: parsed.cwd, ...projectOf(parsed.cwd), title: parsed.title, lastUsed: Math.round(mtime) };
}

/**
 * From the start and end of a transcript: its folder, and its title (custom, else Claude Code's, else the first
 * prompt). Undefined for a transcript without a prompt, or of a `claude -p`/SDK run.
 */
export function parseTranscript(head: string, tail = ""): { cwd: string; title: string } | undefined {
	let cwd: string | undefined;
	let firstPrompt: string | undefined;
	let aiTitle: string | undefined;
	let customTitle: string | undefined;
	let summary: string | undefined;
	let entrypoint: string | undefined;
	const lines = (text: string, partialStart: boolean) => {
		const all = text.split("\n");
		if (partialStart) all.shift();
		return all;
	};
	for (const line of [...lines(head, false), ...lines(tail, true)]) {
		if (!line.startsWith("{")) continue;
		let e: Record<string, unknown>;
		try {
			e = JSON.parse(line);
		} catch {
			continue; // cut off at a buffer edge
		}
		if (e.type === "custom-title" && typeof e.customTitle === "string") customTitle = e.customTitle;
		else if (e.type === "ai-title" && typeof e.aiTitle === "string") aiTitle = e.aiTitle;
		else if (e.type === "summary" && typeof e.summary === "string") summary = e.summary;
		if (!cwd && typeof e.cwd === "string" && e.cwd) cwd = e.cwd;
		if (!entrypoint && typeof e.entrypoint === "string") entrypoint = e.entrypoint;
		if (!firstPrompt && e.type === "user" && !e.isMeta && !e.isSidechain) firstPrompt = promptText(e.message);
	}
	// `claude -p` and SDK runs (scripts, tests, experiments) are not conversations to come back to.
	if (!cwd || !firstPrompt || entrypoint === "sdk-cli") return undefined;
	const title = (customTitle ?? aiTitle ?? summary ?? firstPrompt).replace(/\s+/g, " ").trim();
	return { cwd, title };
}

/** The text a user typed, or undefined for tool results, commands and other harness messages. */
function promptText(message: unknown): string | undefined {
	const content = (message as { content?: unknown } | undefined)?.content;
	let text: string | undefined;
	if (typeof content === "string") text = content;
	else if (Array.isArray(content)) {
		const part = content.find((c) => c && typeof c === "object" && (c as { type?: string }).type === "text") as { text?: string } | undefined;
		if (content.some((c) => (c as { type?: string })?.type === "tool_result")) return undefined;
		text = part?.text;
	}
	text = text?.trim();
	if (!text || text.startsWith("<")) return undefined; // <command-name>, <local-command-...>, caveats
	return text;
}
