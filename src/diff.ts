import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdir, readdir, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { escapeHtml } from "./brief-page.js";
import type { Session } from "./sessions.js";

/**
 * The Diff key: what a session has changed in its working tree, as a page. Plain git, no model call, so it is
 * instant and free. Pages are throwaway: written to a temp folder (DIFF_DIR, which the Windows helper also allows
 * opening files from), one per session, overwritten on every press, deleted after DIFF_TTL_MS, and the folder
 * is removed when the plugin exits. The browser has the page loaded long before it is deleted.
 */

export type FileDiff = { path: string; oldPath?: string; added: number; deleted: number; lines: string[]; binary: boolean };

export type DiffData = {
	root?: string;
	branch?: string;
	upstream?: string;
	ahead: number;
	behind: number;
	head?: string;
	/** Commits not pushed to the upstream (oneline). */
	unpushed: string[];
	files: FileDiff[];
	untracked: string[];
	truncated: boolean;
	error?: string;
};

export type Git = (args: string[], cwd: string) => Promise<{ code: number; out: string }>;

const MAX_LINES = 20_000;
const MAX_UNTRACKED_SHOWN = 20;
const MAX_BYTES = 30 * 1024 * 1024;

export const runGit: Git = (args, cwd) =>
	new Promise((resolve, reject) => {
		const child = spawn("git", ["-c", "core.quotepath=false", ...args], { cwd, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
		const chunks: Buffer[] = [];
		let size = 0;
		child.stdout.on("data", (d: Buffer) => {
			size += d.length;
			if (size > MAX_BYTES) child.kill();
			else chunks.push(d);
		});
		child.on("error", reject);
		child.on("close", (code) => resolve({ code: code ?? 1, out: Buffer.concat(chunks).toString("utf8") }));
	});

export async function collectDiff(cwd: string, git: Git = runGit): Promise<DiffData> {
	const data: DiffData = { ahead: 0, behind: 0, unpushed: [], files: [], untracked: [], truncated: false };
	const top = await git(["rev-parse", "--show-toplevel"], cwd).catch(() => ({ code: 1, out: "" }));
	if (top.code !== 0) return { ...data, error: "Not a git repository (or git is not installed)." };
	data.root = top.out.trim();

	const status = await git(["status", "--porcelain=v1", "-b", "-uall"], cwd);
	for (const line of status.out.split(/\r?\n/)) {
		if (line.startsWith("## ")) Object.assign(data, parseBranch(line.slice(3)));
		else if (line.startsWith("?? ")) data.untracked.push(unquote(line.slice(3)));
	}
	const head = await git(["log", "-1", "--format=%h %s"], cwd);
	if (head.code === 0) data.head = head.out.trim() || undefined;
	if (data.upstream && data.ahead > 0) {
		const log = await git(["log", "--format=%h %s", "@{u}..HEAD"], cwd);
		if (log.code === 0) data.unpushed = log.out.split(/\r?\n/).filter(Boolean);
	}

	const base = ["diff", "--no-color", "--no-ext-diff", "-M"];
	const vsHead = await git([...base, "HEAD"], cwd);
	// No commit yet: staged and unstaged changes separately.
	const text = vsHead.code === 0 ? vsHead.out : (await git([...base, "--cached"], cwd)).out + (await git(base, cwd)).out;
	data.files = parseDiff(text);

	for (const file of data.untracked.slice(0, MAX_UNTRACKED_SHOWN)) {
		// Exit code 1 means "differs", which a new file always does.
		const r = await git([...base, "--no-index", "--", "/dev/null", file], cwd);
		const parsed = parseDiff(r.out)[0];
		if (parsed) data.files.push({ ...parsed, path: file, oldPath: undefined });
	}

	let lines = 0;
	for (const f of data.files) {
		if (lines + f.lines.length > MAX_LINES) {
			f.lines = f.lines.slice(0, Math.max(0, MAX_LINES - lines));
			data.truncated = true;
		}
		lines += f.lines.length;
	}
	return data;
}

/** "main...origin/main [ahead 2, behind 1]" */
export function parseBranch(s: string): Pick<DiffData, "branch" | "upstream" | "ahead" | "behind"> {
	const m = /^(?:No commits yet on )?(.+?)(?:\.\.\.(\S+))?(?: \[(.+)\])?$/.exec(s.trim());
	if (!m) return { ahead: 0, behind: 0 };
	const counts = m[3] ?? "";
	return {
		branch: m[1],
		upstream: m[2],
		ahead: Number(/ahead (\d+)/.exec(counts)?.[1] ?? 0),
		behind: Number(/behind (\d+)/.exec(counts)?.[1] ?? 0),
	};
}

/** Split `git diff` output into files with their hunks and line counts. */
export function parseDiff(text: string): FileDiff[] {
	const files: FileDiff[] = [];
	let cur: FileDiff | undefined;
	let inHunk = false;
	for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
		if (line.startsWith("diff --git ")) {
			const m = /^diff --git (?:"?a\/(.+?)"?) (?:"?b\/(.+?)"?)$/.exec(line);
			cur = { path: m?.[2] ?? line.slice(11), oldPath: undefined, added: 0, deleted: 0, lines: [], binary: false };
			if (m && m[1] !== m[2]) cur.oldPath = m[1];
			files.push(cur);
			inHunk = false;
			continue;
		}
		if (!cur) continue;
		if (line.startsWith("@@")) {
			inHunk = true;
			cur.lines.push(line);
			continue;
		}
		if (!inHunk) {
			if (line.startsWith("Binary files")) cur.binary = true;
			else if (line.startsWith("+++ ") && !line.startsWith("+++ /dev/null")) cur.path = unquote(line.slice(4)).replace(/^b\//, "");
			continue;
		}
		if (line.startsWith("+")) cur.added++;
		else if (line.startsWith("-")) cur.deleted++;
		if (line !== "" || cur.lines.length > 0) cur.lines.push(line);
	}
	for (const f of files) while (f.lines.length && f.lines[f.lines.length - 1] === "") f.lines.pop();
	return files;
}

function unquote(p: string): string {
	return p.startsWith('"') && p.endsWith('"') ? p.slice(1, -1).replace(/\\(.)/g, "$1") : p;
}

export const DIFF_DIR = path.join(os.tmpdir(), "deckard-diffs");
export const DIFF_TTL_MS = 10 * 60_000;

/** Delete diff pages older than DIFF_TTL_MS. Returns how many were deleted. */
export async function pruneDiffs(dir = DIFF_DIR, now = Date.now(), ttl = DIFF_TTL_MS): Promise<number> {
	let names: string[];
	try {
		names = await readdir(dir);
	} catch {
		return 0;
	}
	let deleted = 0;
	for (const n of names.filter((x) => x.startsWith("diff-") && x.endsWith(".html"))) {
		const file = path.join(dir, n);
		try {
			if (now - (await stat(file)).mtimeMs > ttl) {
				await unlink(file);
				deleted++;
			}
		} catch {
			// Gone already, or open somewhere: next time.
		}
	}
	return deleted;
}

/** Remove the whole diff folder (plugin exit). Synchronous, so it can run in an exit handler. */
export function removeDiffDir(dir = DIFF_DIR): void {
	try {
		rmSync(dir, { recursive: true, force: true });
	} catch {
		// Best effort.
	}
}

/** Write the diff page for a session (and clear out expired ones); returns its file. */
export async function writeDiffPage(session: Session, dir = DIFF_DIR, git: Git = runGit): Promise<string> {
	if (!session.cwd) throw new Error("session has no folder");
	await pruneDiffs(dir);
	const data = await collectDiff(session.cwd, git);
	const html = renderDiffPage(data, { title: session.title ?? session.firstPrompt ?? session.worktree ?? session.project, cwd: session.cwd, at: Date.now() });
	await mkdir(dir, { recursive: true });
	const file = path.join(dir, `diff-${session.id.replace(/[^a-zA-Z0-9_-]/g, "_")}.html`);
	await writeFile(file, html, "utf8");
	return file;
}

export function renderDiffPage(d: DiffData, meta: { title: string; cwd: string; at: number }): string {
	const added = d.files.reduce((n, f) => n + f.added, 0);
	const deleted = d.files.reduce((n, f) => n + f.deleted, 0);
	const tracked = d.files.length - Math.min(d.untracked.length, MAX_UNTRACKED_SHOWN);
	const big = d.files.reduce((n, f) => n + f.lines.length, 0) > 3000;

	const branch = d.branch
		? `<span class="chip">${escapeHtml(d.branch)}${d.upstream ? ` → ${escapeHtml(d.upstream)}` : ""}${d.ahead ? ` · ${d.ahead} ahead` : ""}${d.behind ? ` · ${d.behind} behind` : ""}</span>`
		: "";
	const summary = d.error
		? `<p class="empty">${escapeHtml(d.error)}</p>`
		: d.files.length === 0 && d.untracked.length === 0
			? `<p class="empty">No uncommitted changes${d.unpushed.length ? "; see the unpushed commits below" : ""}.</p>`
			: `<p class="stats"><b>${tracked}</b> changed file${tracked === 1 ? "" : "s"}${d.untracked.length ? ` · <b>${d.untracked.length}</b> new` : ""} · <span class="add">+${added}</span> <span class="del">−${deleted}</span></p>`;

	const index = d.files.length
		? `<ul class="index">${d.files
				.map(
					(f, i) =>
						`<li><a href="#f${i}"><code>${escapeHtml(f.path)}</code></a>${f.oldPath ? ` <span class="muted">from <code>${escapeHtml(f.oldPath)}</code></span>` : ""}<span class="n"><span class="add">+${f.added}</span> <span class="del">−${f.deleted}</span></span></li>`,
				)
				.join("")}</ul>`
		: "";

	const files = d.files
		.map((f, i) => {
			const isNew = d.untracked.includes(f.path);
			const body = f.binary
				? `<p class="muted pad">Binary file</p>`
				: `<pre>${f.lines.map((l) => `<span class="${lineClass(l)}">${escapeHtml(l) || " "}</span>`).join("\n")}</pre>`;
			return `<details id="f${i}"${big ? "" : " open"}><summary><code>${escapeHtml(f.path)}</code>${isNew ? ` <span class="tag">new</span>` : ""}<span class="n"><span class="add">+${f.added}</span> <span class="del">−${f.deleted}</span></span></summary>${body}</details>`;
		})
		.join("\n");

	const more = d.untracked.length > MAX_UNTRACKED_SHOWN ? `<p class="muted">${d.untracked.length - MAX_UNTRACKED_SHOWN} more new files not shown: ${d.untracked.slice(MAX_UNTRACKED_SHOWN).map((u) => `<code>${escapeHtml(u)}</code>`).join(", ")}</p>` : "";
	const unpushed = d.unpushed.length ? `<h2>Unpushed commits</h2><ul class="commits">${d.unpushed.map((c) => `<li><code>${escapeHtml(c.slice(0, c.indexOf(" ")))}</code> ${escapeHtml(c.slice(c.indexOf(" ") + 1))}</li>`).join("")}</ul>` : "";

	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Diff · ${escapeHtml(meta.title)}</title>
<style>${CSS}</style>
</head>
<body>
<header>
	<div class="eyebrow"><span class="brand">Deckard diff</span> <code>${escapeHtml(meta.cwd)}</code></div>
	<h1>${escapeHtml(meta.title)}</h1>
	<p>${branch}${d.head ? ` <span class="muted">HEAD <code>${escapeHtml(d.head)}</code></span>` : ""}</p>
	${summary}
</header>
<main>
${index}
${d.truncated ? `<p class="warn">The diff is long: only the first ${MAX_LINES.toLocaleString("en")} lines are shown.</p>` : ""}
${files}
${more}
${unpushed}
<footer>Taken ${escapeHtml(new Date(meta.at).toLocaleString())} with git: working tree and staged changes against HEAD. Press Diff on the deck again for a fresh one.</footer>
</main>
</body>
</html>`;
}

function lineClass(l: string): string {
	if (l.startsWith("@@")) return "h";
	if (l.startsWith("+")) return "a";
	if (l.startsWith("-")) return "d";
	if (l.startsWith("\\")) return "m";
	return "c";
}

const CSS = `
:root {
	--bg: #f7f7f5; --panel: #fff; --ink: #1d1e21; --muted: #5d6068; --line: #e7e6e2; --soft: #f2f2ef;
	--add: #e4f1e8; --add-ink: #1f5c35; --del: #f9e9e7; --del-ink: #8e2d27; --hunk: #4a6fae; --amber: #985a14; --amber-bg: #fbf3e5;
	--mono: ui-monospace, "Cascadia Code", Consolas, Menlo, monospace;
	--sans: "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif;
	color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
	:root {
		--bg: #111214; --panel: #17181b; --ink: #e5e5e2; --muted: #a2a4aa; --line: #26282c; --soft: #1e1f23;
		--add: #15241a; --add-ink: #9bd3ad; --del: #2a1919; --del-ink: #eea79f; --hunk: #8fa9d9; --amber: #ddb06a; --amber-bg: #262018;
	}
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 15px/1.5 var(--sans); }
header, main { max-width: 1100px; margin: 0 auto; padding: 0 24px; }
header { padding-top: 28px; }
.eyebrow { color: var(--muted); font-size: 13px; display: flex; gap: 12px; flex-wrap: wrap; }
.brand { font-weight: 700; color: var(--hunk); }
h1 { font-size: 24px; margin: 6px 0 10px; }
h2 { font-size: 17px; margin: 28px 0 8px; }
code, pre { font-family: var(--mono); font-size: 13px; }
.chip { display: inline-block; padding: 2px 10px; border-radius: 99px; background: var(--soft); border: 1px solid var(--line); font-family: var(--mono); font-size: 13px; }
.muted { color: var(--muted); }
.stats { font-size: 16px; }
.add { color: var(--add-ink); font-family: var(--mono); }
.del { color: var(--del-ink); font-family: var(--mono); }
.empty { font-size: 17px; color: var(--muted); }
.warn { background: var(--amber-bg); color: var(--amber); padding: 8px 12px; border-radius: 8px; }
.index { list-style: none; padding: 0; margin: 16px 0; border: 1px solid var(--line); border-radius: 10px; background: var(--panel); }
.index li { display: flex; gap: 8px; padding: 6px 12px; border-top: 1px solid var(--line); }
.index li:first-child { border-top: 0; }
.index a { color: inherit; text-decoration: none; }
.index a:hover { text-decoration: underline; }
.n { margin-left: auto; white-space: nowrap; }
details { margin: 14px 0; border: 1px solid var(--line); border-radius: 10px; background: var(--panel); overflow: hidden; }
summary { cursor: pointer; padding: 8px 12px; display: flex; gap: 8px; align-items: center; background: var(--soft); }
.tag { font-size: 11px; text-transform: uppercase; letter-spacing: .05em; padding: 1px 6px; border-radius: 4px; background: var(--add); color: var(--add-ink); }
pre { margin: 0; padding: 8px 0; overflow-x: auto; line-height: 1.45; }
pre span { display: block; padding: 0 12px; white-space: pre; }
pre .a { background: var(--add); color: var(--add-ink); }
pre .d { background: var(--del); color: var(--del-ink); }
pre .h { color: var(--hunk); padding-top: 6px; }
pre .m { color: var(--muted); }
.pad { padding: 8px 12px; margin: 0; }
.commits { padding-left: 20px; }
footer { color: var(--muted); font-size: 13px; margin: 32px 0; }
`;
