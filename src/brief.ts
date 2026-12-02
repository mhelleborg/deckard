import { spawn as nodeSpawn } from "node:child_process";
import { access, mkdir, open, readdir, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BRIEF_SCHEMA, type BriefContent, renderBriefPage } from "./brief-page.js";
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
/** A brief whose session is gone (or that nothing points at) is deleted after this long. */
const ORPHAN_MS = 24 * 3_600_000;

export const BRIEF_PROMPT = `You are briefing the person who owns this session. They have not been watching it.
This is a read-only fork of the session: the original keeps going. Do not change any files.

Fill in the brief as structured output; it is rendered into a page for them. They should understand the session in
two minutes and be able to drill into the details. Follow the field descriptions.

- Be concrete and honest. Do not pad, do not praise the work, do not invent results: if you did not run or check
  something, it goes under unverified.
- Needs you comes first on the page: put every open decision, question, risk and blocker there, most important first,
  with your recommendation. If nothing needs them, leave it empty.
- Quote their request verbatim. Call out every deviation, assumption and narrowing of scope.
- Group done work by purpose. Back each item with real evidence from the session (diffs, commands, outputs),
  trimmed to the lines that matter.
- Use \`backticks\` for paths, commands and identifiers. **Bold** sparingly. No other markdown, no HTML.
- You may use Read, Grep, Glob and git (diff, status, log, show) to confirm details or fetch diffs.`;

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
	 * The deck's Brief key. Press: open the latest brief, however old (also while a new one is being written);
	 * write one if there is none. Long press (`force`): write a new one.
	 */
	async request(session: Session, force = false): Promise<BriefOutcome> {
		const b = session.brief;
		if (!force && b?.file && (await exists(b.file))) {
			await this.openBrief(session);
			return "opened";
		}
		if (b?.status === "running") return "busy";
		return this.start(session) ? "started" : "unavailable";
	}

	async openBrief(session: Session): Promise<void> {
		const b = session.brief;
		if (!b?.file) return;
		await this.deps.open(b.file);
		// While a new brief is being written, the file is the previous one: "seen" belongs to the new one.
		if (b.status === "ready" && !b.seen) this.deps.store.setBrief(session.id, { ...b, seen: true });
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
		// The previous brief stays openable while the new one is written.
		const keep = previous?.status === "ready" || (previous?.status === "running" && previous.file) ? previous : undefined;
		store.setBrief(session.id, { status: "running", startedAt, seen: false, file: keep?.file, finishedAt: keep?.finishedAt });
		log(`brief: forking ${session.id}`);

		const env: NodeJS.ProcessEnv = { ...process.env, DECKARD_HOOK: "off" };
		// Started from inside Claude Code (tests, dev): these would mark the fork as a child session.
		delete env.CLAUDECODE;
		delete env.CLAUDE_CODE_ENTRYPOINT;
		delete env.CLAUDE_CODE_CHILD_SESSION;

		// Started at once (so a second press sees it running); the model lookup only delays the spawn.
		const placeholder = { killed: false, kill() { this.killed = true; } };
		this.#running.set(session.id, placeholder);
		void sessionModel(session.transcriptPath).then((model) => {
			if (placeholder.killed || this.#running.get(session.id) !== placeholder) return;
			this.#fork(session, startedAt, keep, model, env, spawn);
		});
		return true;
	}

	#fork(session: Session, startedAt: number, keep: Brief | undefined, model: string | undefined, env: NodeJS.ProcessEnv, spawn: Spawn): void {
		const { store, log } = this.deps;
		const child = spawn(this.deps.claude ?? (process.platform === "win32" ? "claude.exe" : "claude"), briefArgs(session.id, { model }), { cwd: session.cwd, env, windowsHide: true });
		this.#running.set(session.id, child);
		let out = "";
		let err = "";
		child.stdout?.setEncoding("utf8").on("data", (d: string) => (out += d));
		child.stderr?.setEncoding("utf8").on("data", (d: string) => (err = (err + d).slice(-2000)));
		child.stdin?.end(briefPrompt());
		const timer = setTimeout(() => child.kill(), TIMEOUT_MS);

		const finish = async (error?: string) => {
			clearTimeout(timer);
			if (!this.#running.has(session.id)) return;
			this.#running.delete(session.id);
			const cur = store.get(session.id)?.brief;
			if (!store.get(session.id) || cur?.startedAt !== startedAt) return; // Session gone, or superseded.
			try {
				if (error) throw new Error(error);
				const r = parseResult(out);
				const u = r.usage;
				const cached = u ? Math.round((100 * u.cacheRead) / Math.max(1, u.cacheRead + u.cacheWrite + u.input)) : undefined;
				const html = r.structured
					? renderBriefPage(r.structured, {
							sessionId: session.id,
							title: session.title ?? session.firstPrompt ?? session.worktree ?? session.project,
							project: session.project,
							worktree: session.worktree,
							cwd: session.cwd,
							startedAt,
							finishedAt: Date.now(),
							costUsd: r.costUsd,
							cachePct: cached,
						})
					: extractHtml(r.text);
				const dir = this.deps.dir ?? BRIEF_DIR;
				await mkdir(dir, { recursive: true });
				const file = path.join(dir, `${safeName(session.id)}-${startedAt}.html`);
				await writeFile(file, html, "utf8");
				store.setBrief(session.id, { ...cur, status: "ready", finishedAt: Date.now(), file, seen: false, stale: false });
				// The new brief replaces the old one.
				if (cur.file && cur.file !== file) await unlink(cur.file).catch(() => {});
				log(`brief: ready for ${session.id} (${Math.round((Date.now() - startedAt) / 1000)} s, ${model ?? "default model"}, ${cached ?? "?"}% from cache, ${r.costUsd?.toFixed(2) ?? "?"})`);
			} catch (e) {
				log(`brief: failed for ${session.id}: ${e} ${err.trim()}`);
				// Keep the previous brief around if there was one: it is still worth opening.
				store.setBrief(
					session.id,
					keep?.file
						? { ...keep, status: "ready", seen: true, stale: true }
						: { status: "failed", startedAt, finishedAt: Date.now(), seen: false, error: String(e instanceof Error ? e.message : e) },
				);
			}
		};
		child.on("error", (e) => void finish(`could not start claude: ${e.message}`));
		child.on("close", (code) => void finish(code === 0 ? undefined : `claude exited with ${code}`));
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

const GUARD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "brief-guard.mjs");

/**
 * The fork's command line. It is built so that the fork's first request starts with exactly the same bytes as the
 * session's own requests (same tools, system prompt, model, messages), so it is served from the session's prompt
 * cache instead of paying for the whole context again:
 *
 * - no --tools, --strict-mcp-config, --disallowedTools or --json-schema: each changes the tool list, which comes
 *   first in the request (measured: a full cache miss);
 * - the session's own model (a different model never shares a cache);
 * - the system prompt is the session's recorded one (Claude Code's default --system-prompt-snapshot on).
 *
 * Read-only is enforced without touching the tool list: a PreToolUse guard hook (brief-guard.mjs) denies everything
 * but reading and read-only git, also over the user's own allow rules, and dontAsk denies anything else unapproved.
 * The JSON schema goes in the prompt, at the end, where it does not disturb the cached prefix.
 */
export function briefArgs(sessionId: string, opts: { model?: string; node?: string; guard?: string } = {}): string[] {
	const guard = `"${opts.node ?? process.execPath}" "${opts.guard ?? GUARD}"`;
	return [
		"-p",
		"--resume",
		sessionId,
		"--fork-session",
		"--no-session-persistence",
		"--output-format",
		"json",
		"--permission-mode",
		"dontAsk",
		"--allowedTools",
		"Read",
		"Grep",
		"Glob",
		"Bash(git diff:*)",
		"Bash(git status:*)",
		"Bash(git log:*)",
		"Bash(git show:*)",
		"--settings",
		JSON.stringify({ hooks: { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: guard, timeout: 10 }] }] } }),
		...(opts.model ? ["--model", opts.model] : []),
	];
}

/** The prompt sent to the fork: instructions, then the schema of the reply. */
export function briefPrompt(): string {
	return `${BRIEF_PROMPT}\n\nReply with only a JSON object (no code fences, no prose before or after) that matches this JSON Schema:\n${JSON.stringify(BRIEF_SCHEMA)}`;
}

export type ForkUsage = { input: number; cacheRead: number; cacheWrite: number; output: number };

/** The outcome of `claude -p --output-format json`: the brief content, or (fallback) the reply text. */
export function parseResult(stdout: string): { structured?: BriefContent; text: string; costUsd?: number; usage?: ForkUsage } {
	const line = stdout.trim().split(/\r?\n/).reverse().find((l) => l.startsWith("{"));
	if (!line) throw new Error("no result from claude");
	const r = JSON.parse(line) as {
		result?: string;
		structured_output?: unknown;
		is_error?: boolean;
		subtype?: string;
		total_cost_usd?: number;
		usage?: { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; output_tokens?: number };
	};
	if (r.is_error) throw new Error(`claude reported ${r.subtype ?? "an error"}: ${String(r.result ?? "").slice(0, 200)}`);
	if (r.structured_output === undefined && typeof r.result !== "string") throw new Error("claude returned no brief");
	const text = r.result ?? "";
	const structured = normalizeBrief(r.structured_output ?? jsonIn(text));
	const u = r.usage;
	const usage = u
		? { input: u.input_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, output: u.output_tokens ?? 0 }
		: undefined;
	return { structured, text, costUsd: r.total_cost_usd, usage };
}

/** The JSON object in a reply (tolerating code fences or stray prose around it). */
function jsonIn(text: string): unknown {
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start < 0 || end <= start) return undefined;
	try {
		return JSON.parse(text.slice(start, end + 1));
	} catch {
		return undefined;
	}
}

/** Accept a reply as a brief if it has the essentials; fill in anything optional that is missing. */
export function normalizeBrief(x: unknown): BriefContent | undefined {
	if (!x || typeof x !== "object") return undefined;
	const o = x as Record<string, unknown>;
	if (typeof o.headline !== "string" || !o.goal || typeof o.goal !== "object") return undefined;
	const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]).filter((i) => i && typeof i === "object") : []);
	const goal = o.goal as Record<string, unknown>;
	const ver = (o.verification ?? {}) as Record<string, unknown>;
	const statuses = ["needs_you", "blocked", "working", "done", "on_track"];
	return {
		headline: o.headline,
		status: (statuses.includes(o.status as string) ? o.status : "working") as BriefContent["status"],
		needsYou: list<BriefContent["needsYou"][number]>(o.needsYou).map((n) => ({ ...n, options: Array.isArray(n.options) ? n.options : [], recommendation: n.recommendation ?? "" })),
		goal: { request: String(goal.request ?? ""), understanding: String(goal.understanding ?? ""), deviations: list(goal.deviations) },
		done: list<BriefContent["done"][number]>(o.done).map((d) => ({ ...d, files: Array.isArray(d.files) ? d.files : [], evidence: list(d.evidence) })),
		verification: { verified: list(ver.verified), unverified: list(ver.unverified) },
		next: list<BriefContent["next"][number]>(o.next).map((n) => ({ ...n, detail: n.detail ?? "", blockedBy: n.blockedBy ?? "" })),
		files: list(o.files),
	};
}

/** The model the session last used, from the tail of its transcript: a fork on another model shares no cache. */
export async function sessionModel(transcript?: string): Promise<string | undefined> {
	if (!transcript) return undefined;
	try {
		const fh = await open(transcript, "r");
		try {
			const { size } = await fh.stat();
			const len = Math.min(size, 512 * 1024);
			const buf = Buffer.alloc(len);
			await fh.read(buf, 0, len, size - len);
			const models = [...buf.toString("utf8").matchAll(/"model"\s*:\s*"(claude-[^"]+)"/g)];
			return models.at(-1)?.[1];
		} finally {
			await fh.close();
		}
	} catch {
		return undefined;
	}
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

/**
 * Cleanup: keep the latest brief of every live session (`keep`); delete any other brief once it is a day old
 * (its session ended, or it was replaced while the plugin was down). Returns the number of files deleted.
 */
export async function pruneBriefs(keep: Iterable<string>, dir = BRIEF_DIR, now = Date.now()): Promise<number> {
	const kept = new Set([...keep].map((f) => path.resolve(f).toLowerCase()));
	let names: string[];
	try {
		names = await readdir(dir);
	} catch {
		return 0;
	}
	let deleted = 0;
	for (const n of names.filter((x) => x.endsWith(".html"))) {
		const file = path.join(dir, n);
		if (kept.has(path.resolve(file).toLowerCase())) continue;
		try {
			if (now - (await stat(file)).mtimeMs > ORPHAN_MS) {
				await unlink(file);
				deleted++;
			}
		} catch {
			// Gone or locked: leave it.
		}
	}
	return deleted;
}

async function exists(file: string): Promise<boolean> {
	return access(file).then(
		() => true,
		() => false,
	);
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
