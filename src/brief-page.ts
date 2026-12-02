/**
 * The brief page: a fixed, designed template filled with structured content from the session fork.
 *
 * The fork returns JSON matching BRIEF_SCHEMA (claude -p --json-schema); this module renders it. All model text is
 * escaped here, then a small safe subset of markdown is applied (`code`, **bold**, *em*), so the page never contains
 * markup the model wrote.
 */

export type NeedKind = "decision" | "question" | "risk" | "blocker" | "review";
export type BriefStatusTone = "needs_you" | "blocked" | "working" | "done" | "on_track";

export type BriefContent = {
	headline: string;
	status: BriefStatusTone;
	needsYou: { kind: NeedKind; title: string; detail: string; options: string[]; recommendation: string }[];
	goal: { request: string; understanding: string; deviations: { what: string; why: string }[] };
	done: {
		title: string;
		why: string;
		files: string[];
		evidence: { kind: "diff" | "command" | "output" | "code"; label: string; content: string }[];
	}[];
	verification: {
		verified: { what: string; how: string; result: "pass" | "fail" | "partial" }[];
		unverified: { what: string; why: string }[];
	};
	next: { step: string; detail: string; blockedBy: string }[];
	files: { path: string; change: "added" | "modified" | "deleted" | "renamed"; summary: string }[];
};

export type BriefMeta = {
	sessionId: string;
	title: string;
	project: string;
	worktree?: string;
	cwd?: string;
	/** When the fork started and finished (ms since epoch). */
	startedAt: number;
	finishedAt: number;
	costUsd?: number;
	/** Share of the fork's input read from the session's prompt cache (0-100). */
	cachePct?: number;
};

const str = (description: string) => ({ type: "string", description });
const obj = (properties: Record<string, unknown>, description?: string) => ({
	type: "object",
	additionalProperties: false,
	required: Object.keys(properties),
	properties,
	...(description ? { description } : {}),
});
const arr = (items: unknown, description: string) => ({ type: "array", items, description });

/** What the fork must return. Field descriptions double as writing instructions. */
export const BRIEF_SCHEMA = obj({
	headline: str("One plain sentence on where things stand right now, e.g. 'Briefs work end to end; nothing is committed and the physical deck is untested.' Max ~25 words."),
	status: {
		type: "string",
		enum: ["needs_you", "blocked", "working", "done", "on_track"],
		description: "needs_you: waiting on the owner's decision or answer. blocked: cannot proceed. working: mid-task. done: the request is finished. on_track: progressing, nothing needed.",
	},
	needsYou: arr(
		obj({
			kind: { type: "string", enum: ["decision", "question", "risk", "blocker", "review"] },
			title: str("Short, specific, phrased as the thing to decide or know (max ~12 words)."),
			detail: str("Context needed to act on it, 1-3 sentences."),
			options: arr({ type: "string" }, "The concrete choices, if it is a decision or question. Empty otherwise."),
			recommendation: str("Your recommendation and why, one sentence. Empty string if none."),
		}),
		"Everything that needs the owner, most important first. Empty if nothing does. Do not invent items.",
	),
	goal: obj({
		request: str("What the owner asked for, quoted verbatim from their messages (the essential parts; join several with ' … ')."),
		understanding: str("How you understood it, 1-2 sentences."),
		deviations: arr(obj({ what: str("Where you deviated, assumed or narrowed scope."), why: str("Why.") }), "Empty if none."),
	}),
	done: arr(
		obj({
			title: str("What was achieved, as an outcome (max ~10 words)."),
			why: str("Why it was needed or how it serves the goal, one sentence."),
			files: arr({ type: "string" }, "Repo-relative paths touched for this item."),
			evidence: arr(
				obj({
					kind: { type: "string", enum: ["diff", "command", "output", "code"] },
					label: str("Short caption, e.g. the file or command."),
					content: str("The diff (unified, with +/- lines), command, output or code, trimmed to what matters (max ~40 lines)."),
				}),
				"Supporting material the owner can expand. Prefer real diffs and outputs from the session.",
			),
		}),
		"Work done so far, grouped by purpose (not by file), in the order it matters.",
	),
	verification: obj({
		verified: arr(obj({ what: str("What was checked."), how: str("How (test, command, manual)."), result: { type: "string", enum: ["pass", "fail", "partial"] } }), "Only checks that actually ran in this session."),
		unverified: arr(obj({ what: str("What is not verified."), why: str("Why not, or what it would take.") }), "Be plain about gaps."),
	}),
	next: arr(
		obj({ step: str("The next step, imperative (max ~10 words)."), detail: str("One sentence, or empty."), blockedBy: str("What it waits on, or empty.") }),
		"Planned next steps in order.",
	),
	files: arr(
		obj({ path: str("Repo-relative path."), change: { type: "string", enum: ["added", "modified", "deleted", "renamed"] }, summary: str("What changed in it, a few words.") }),
		"Every file changed in the session.",
	),
});

const STATUS: Record<BriefStatusTone, { label: string; cls: string }> = {
	needs_you: { label: "Needs you", cls: "amber" },
	blocked: { label: "Blocked", cls: "red" },
	working: { label: "In progress", cls: "blue" },
	done: { label: "Done", cls: "green" },
	on_track: { label: "On track", cls: "green" },
};

const KIND: Record<NeedKind, { label: string; cls: string }> = {
	decision: { label: "Decision", cls: "amber" },
	question: { label: "Question", cls: "blue" },
	risk: { label: "Risk", cls: "red" },
	blocker: { label: "Blocker", cls: "red" },
	review: { label: "Review", cls: "violet" },
};

export function escapeHtml(s: string): string {
	return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Escape, then allow `code`, **bold** and *em*. */
export function inline(s: string): string {
	return escapeHtml(s)
		.replace(/`([^`\n]+)`/g, "<code>$1</code>")
		.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
		.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, "$1<em>$2</em>");
}

function block(kind: string, content: string): string {
	const lines = String(content ?? "").replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
	if (kind !== "diff") return lines.map((l) => `<span class="ln">${escapeHtml(l) || " "}</span>`).join("");
	return lines
		.map((l) => {
			const cls = l.startsWith("+++") || l.startsWith("---") ? "dh" : l.startsWith("@@") ? "dm" : l.startsWith("+") ? "da" : l.startsWith("-") ? "dd" : "";
			return `<span class="ln ${cls}">${escapeHtml(l) || " "}</span>`;
		})
		.join("");
}

function pill(label: string, cls: string): string {
	return `<span class="pill ${cls}">${escapeHtml(label)}</span>`;
}

function section(id: string, title: string, count: string, body: string): string {
	return `<section id="${id}"><h2>${escapeHtml(title)}${count ? `<span class="count">${escapeHtml(count)}</span>` : ""}</h2>${body}</section>`;
}

const ICON = {
	check: `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10.5l4 4 8-9" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
	cross: `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>`,
	partial: `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10h12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>`,
	open: `<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="6" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="3 3"/></svg>`,
	turn: `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 5v4a3 3 0 003 3h9m-4-4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
	copy: `<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="7" y="7" width="9" height="9" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M13 5V4.5A1.5 1.5 0 0011.5 3h-7A1.5 1.5 0 003 4.5v7A1.5 1.5 0 004.5 13H5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>`,
};

export function renderBriefPage(c: BriefContent, meta: BriefMeta): string {
	const status = STATUS[c.status] ?? STATUS.working;
	const needs = c.needsYou ?? [];
	const done = c.done ?? [];
	const verified = c.verification?.verified ?? [];
	const unverified = c.verification?.unverified ?? [];
	const next = c.next ?? [];
	const files = c.files ?? [];
	const passed = verified.filter((v) => v.result === "pass").length;
	const where = meta.worktree ? `${meta.project} · ${meta.worktree}` : meta.project;
	const tookSec = Math.max(1, Math.round((meta.finishedAt - meta.startedAt) / 1000));

	const toc: [string, string, number | string][] = [];
	const sections: string[] = [];

	if (needs.length) {
		toc.push(["needs", "Needs you", needs.length]);
		sections.push(
			section(
				"needs",
				"Needs you",
				String(needs.length),
				`<div class="needs">${needs
					.map((n, i) => {
						const k = KIND[n.kind] ?? KIND.question;
						return `<article class="need ${k.cls}">
	<header><span class="num">${i + 1}</span>${pill(k.label, k.cls)}<h3>${inline(n.title)}</h3></header>
	<p>${inline(n.detail)}</p>
	${n.options?.length ? `<div class="options">${n.options.map((o) => `<button type="button" class="opt" data-reply="${escapeHtml(`${n.title}: ${o}`)}" title="Copy as a reply">${inline(o)}</button>`).join("")}<span class="hint">click to copy as a reply</span></div>` : ""}
	${n.recommendation ? `<p class="rec"><span>Suggested</span>${inline(n.recommendation)}</p>` : ""}
</article>`;
					})
					.join("")}</div>`,
			),
		);
	}

	toc.push(["goal", "Goal", ""]);
	sections.push(
		section(
			"goal",
			"Goal",
			"",
			`<blockquote class="ask"><span class="who">You asked</span>${inline(c.goal?.request ?? "")}</blockquote>
<p class="understood"><span class="label">Understood as</span>${inline(c.goal?.understanding ?? "")}</p>
${
	c.goal?.deviations?.length
		? `<div class="devs"><h3>Deviations and assumptions</h3><ul>${c.goal.deviations
				.map((d) => `<li>${ICON.turn}<div><strong>${inline(d.what)}</strong><span>${inline(d.why)}</span></div></li>`)
				.join("")}</ul></div>`
		: ""
}`,
		),
	);

	if (done.length) {
		toc.push(["done", "Done so far", done.length]);
		sections.push(
			section(
				"done",
				"Done so far",
				String(done.length),
				`<ol class="done">${done
					.map(
						(d) => `<li>
	<div class="dot"></div>
	<div class="item">
		<h3>${inline(d.title)}</h3>
		<p>${inline(d.why)}</p>
		${d.files?.length ? `<div class="chips">${d.files.map((f) => `<code class="chip">${escapeHtml(f)}</code>`).join("")}</div>` : ""}
		${(d.evidence ?? [])
			.map(
				(e) => `<details class="ev ${e.kind}"><summary><span class="evk">${escapeHtml(e.kind)}</span>${inline(e.label)}</summary><div class="code"><button class="copy" title="Copy">${ICON.copy}</button><pre>${block(e.kind, e.content)}</pre></div></details>`,
			)
			.join("")}
	</div>
</li>`,
					)
					.join("")}</ol>`,
			),
		);
	}

	toc.push(["state", "State", verified.length ? `${passed}/${verified.length}` : ""]);
	sections.push(
		section(
			"state",
			"State",
			"",
			`<div class="state">
	<div class="col"><h3>Verified</h3>${
		verified.length
			? `<ul class="checks">${verified
					.map((v) => `<li class="${v.result}">${v.result === "pass" ? ICON.check : v.result === "fail" ? ICON.cross : ICON.partial}<div><strong>${inline(v.what)}</strong><span>${inline(v.how)}</span></div></li>`)
					.join("")}</ul>`
			: `<p class="empty">Nothing was verified in this session.</p>`
	}</div>
	<div class="col"><h3>Not verified</h3>${
		unverified.length
			? `<ul class="checks">${unverified.map((u) => `<li class="open">${ICON.open}<div><strong>${inline(u.what)}</strong><span>${inline(u.why)}</span></div></li>`).join("")}</ul>`
			: `<p class="empty">No known gaps.</p>`
	}</div>
</div>`,
		),
	);

	if (next.length) {
		toc.push(["next", "Next", next.length]);
		sections.push(
			section(
				"next",
				"Next",
				String(next.length),
				`<ol class="next">${next
					.map(
						(n, i) =>
							`<li${n.blockedBy ? ' class="blocked"' : ""}><span class="step">${i + 1}</span><div><strong>${inline(n.step)}</strong>${n.detail ? `<span>${inline(n.detail)}</span>` : ""}${n.blockedBy ? `<em class="wait">Waits on: ${inline(n.blockedBy)}</em>` : ""}</div></li>`,
					)
					.join("")}</ol>`,
			),
		);
	}

	if (files.length) {
		toc.push(["files", "Files", files.length]);
		sections.push(
			section(
				"files",
				"Files changed",
				String(files.length),
				`<table class="files"><tbody>${files
					.map((f) => `<tr><td><span class="chg ${f.change}">${escapeHtml(f.change)}</span></td><td><code>${escapeHtml(f.path)}</code></td><td>${inline(f.summary)}</td></tr>`)
					.join("")}</tbody></table>`,
			),
		);
	}

	const stats = [
		needs.length ? `<span class="stat amber"><b>${needs.length}</b> need${needs.length === 1 ? "s" : ""} you</span>` : "",
		done.length ? `<span class="stat"><b>${done.length}</b> done</span>` : "",
		verified.length ? `<span class="stat ${passed === verified.length ? "green" : "amber"}"><b>${passed}/${verified.length}</b> checks pass</span>` : "",
		unverified.length ? `<span class="stat"><b>${unverified.length}</b> unverified</span>` : "",
		files.length ? `<span class="stat"><b>${files.length}</b> file${files.length === 1 ? "" : "s"}</span>` : "",
	].join("");

	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:">
<title>Brief · ${escapeHtml(meta.title)}</title>
<style>${CSS}</style>
</head>
<body>
<div id="age" class="aging" hidden></div>
<header class="top">
	<div class="wrap">
		<div class="eyebrow"><span class="brand">Deckard brief</span><span>${escapeHtml(where)}</span></div>
		<h1>${escapeHtml(meta.title)}</h1>
		<p class="headline">${pill(status.label, status.cls)}${inline(c.headline)}</p>
		<div class="stats">${stats}</div>
	</div>
</header>
<div class="layout">
	<nav class="toc" aria-label="Sections">
		${toc.map(([id, label, n]) => `<a href="#${id}">${escapeHtml(label)}${n !== "" ? `<span>${escapeHtml(String(n))}</span>` : ""}</a>`).join("")}
		<div class="tools"><button id="expand" type="button">Expand all</button></div>
	</nav>
	<main>${sections.join("\n")}
	<footer>
		<span>Written <time id="written" datetime="${new Date(meta.finishedAt).toISOString()}">${escapeHtml(new Date(meta.finishedAt).toLocaleString())}</time> by a read-only fork of the session in ${tookSec} s${meta.costUsd ? ` · $${meta.costUsd.toFixed(2)}` : ""}${meta.cachePct !== undefined ? ` · ${meta.cachePct}% from the session's cache` : ""}</span>
		${meta.cwd ? `<span><code>${escapeHtml(meta.cwd)}</code></span>` : ""}
		<span>Session <code>${escapeHtml(meta.sessionId.slice(0, 8))}</code> · hold the Brief key on the deck for a fresh one</span>
	</footer>
	</main>
</div>
<script>${SCRIPT}</script>
</body>
</html>`;
}

const SCRIPT = `
(() => {
	const written = new Date(document.getElementById("written").dateTime).getTime();
	const age = document.getElementById("age");
	const rel = (ms) => { const m = Math.round(ms / 60000); return m < 1 ? "just now" : m < 60 ? m + " min ago" : m < 1440 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + " d ago"; };
	const tick = () => {
		const ms = Date.now() - written;
		document.getElementById("written").textContent = rel(ms) + " (" + new Date(written).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) + ")";
		if (ms > 15 * 60000) { age.hidden = false; age.textContent = "Written " + rel(ms) + ". The session may have moved on since; hold the Brief key on the deck for a fresh one."; }
	};
	tick(); setInterval(tick, 30000);

	const btn = document.getElementById("expand");
	const all = () => [...document.querySelectorAll("details")];
	const sync = () => { btn.textContent = all().length && all().every((d) => d.open) ? "Collapse all" : "Expand all"; btn.hidden = !all().length; };
	btn.addEventListener("click", () => { const open = !all().every((d) => d.open); all().forEach((d) => (d.open = open)); sync(); });
	all().forEach((d) => d.addEventListener("toggle", sync)); sync();
	document.addEventListener("keydown", (e) => { if (e.key === "e" && !e.ctrlKey && !e.metaKey && !e.altKey) btn.click(); });

	document.querySelectorAll("button.opt").forEach((b) => b.addEventListener("click", async () => {
		try { await navigator.clipboard.writeText(b.dataset.reply); b.classList.add("ok"); setTimeout(() => b.classList.remove("ok"), 1200); } catch {}
	}));
	if (location.hash === "#expand") all().forEach((d) => (d.open = true)), sync();
	window.addEventListener("beforeprint", () => all().forEach((d) => (d.open = true)));

	document.querySelectorAll("button.copy").forEach((b) => b.addEventListener("click", async () => {
		const text = [...b.parentElement.querySelectorAll(".ln")].map((l) => l.textContent).join("\\n");
		try { await navigator.clipboard.writeText(text); b.classList.add("ok"); setTimeout(() => b.classList.remove("ok"), 1200); } catch {}
	}));

	const links = [...document.querySelectorAll(".toc a")];
	const spy = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) links.forEach((a) => a.classList.toggle("on", a.getAttribute("href") === "#" + e.target.id)); }), { rootMargin: "-20% 0px -70% 0px" });
	document.querySelectorAll("main section").forEach((s) => spy.observe(s));
})();
`;

const CSS = `
:root {
	--bg: #f7f7f5; --panel: #ffffff; --ink: #1d1e21; --muted: #5d6068; --faint: #6c6f77; --line: #e7e6e2; --soft: #f2f2ef;
	--amber: #985a14; --amber-bg: #fbf3e5; --amber-line: #ecd5ad; --amber-mark: #d09a45;
	--red: #ae3a33; --red-bg: #fbeeec; --green: #2d7548; --green-bg: #ebf4ed; --blue: #335fa8; --blue-bg: #edf1f9;
	--violet: #5e4bb0; --violet-bg: #f1eef9;
	--code-bg: #fafaf8; --code-ink: #2b2d31; --add: #e4f1e8; --add-ink: #1f5c35; --del: #f9e9e7; --del-ink: #8e2d27;
	--hunk: #4a6fae; --dhead: #6b6e75;
	--shadow: 0 1px 2px #1d1e210a;
	--mono: ui-monospace, "Cascadia Code", Consolas, Menlo, monospace;
	--sans: "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif;
	color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
	:root {
		--bg: #111214; --panel: #17181b; --ink: #e5e5e2; --muted: #a2a4aa; --faint: #808389; --line: #26282c; --soft: #1e1f23;
		--amber: #ddb06a; --amber-bg: #262018; --amber-line: #54452c; --amber-mark: #c99a52;
		--red: #e8958c; --red-bg: #2b1c1b; --green: #82c69a; --green-bg: #18251d; --blue: #94b2e6; --blue-bg: #1a2130;
		--violet: #b4a7ea; --violet-bg: #211e30;
		--code-bg: #131416; --code-ink: #d6d6d2; --add: #15241a; --add-ink: #9bd3ad; --del: #2a1919; --del-ink: #eea79f;
		--hunk: #8fa9d9; --dhead: #8c8f95;
		--shadow: none;
	}
}
* { box-sizing: border-box; }
html { scroll-behavior: smooth; scroll-padding-top: 16px; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 15px/1.6 var(--sans); -webkit-font-smoothing: antialiased; }
code { font: 0.88em var(--mono); font-variant-ligatures: none; background: var(--soft); border: 1px solid var(--line); border-radius: 5px; padding: 0.05em 0.35em; }
strong { font-weight: 630; }
h1, h2, h3 { line-height: 1.25; margin: 0; }

.aging { position: sticky; top: 0; z-index: 5; background: var(--amber-bg); color: var(--amber); border-bottom: 1px solid var(--amber-line); padding: 8px 24px; font-size: 13.5px; font-weight: 600; text-align: center; }

.top { background: var(--panel); border-bottom: 1px solid var(--line); }
.wrap { max-width: 1120px; margin: 0 auto; padding: 32px 32px 26px; }
.eyebrow { display: flex; gap: 10px; align-items: center; color: var(--muted); font-size: 13px; font-weight: 600; letter-spacing: 0.01em; }
.eyebrow .brand { color: var(--violet); text-transform: uppercase; letter-spacing: 0.08em; font-size: 11.5px; }
.eyebrow span + span::before { content: "·"; margin-right: 10px; color: var(--faint); }
h1 { font-size: 30px; font-weight: 680; letter-spacing: -0.015em; margin: 8px 0 12px; }
.headline { margin: 0; font-size: 17.5px; line-height: 1.55; color: var(--ink); max-width: 880px; }
.headline .pill { margin-right: 10px; top: -2px; }
.stats { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 18px; }
.stat { font-size: 13px; color: var(--muted); background: var(--soft); border: 1px solid var(--line); border-radius: 999px; padding: 3px 12px; }
.stat b { color: var(--ink); font-weight: 700; }
.stat.amber { background: var(--amber-bg); border-color: var(--amber-line); color: var(--amber); }
.stat.amber b, .stat.green b { color: inherit; }
.stat.green { background: var(--green-bg); color: var(--green); border-color: transparent; }

.pill { display: inline-block; font-size: 11.5px; font-weight: 650; letter-spacing: 0.04em; text-transform: uppercase; border-radius: 6px; padding: 3px 8px; white-space: nowrap; position: relative; top: -1px; }
.pill.amber { background: var(--amber-bg); color: var(--amber); box-shadow: inset 0 0 0 1px var(--amber-line); }
.pill.red { background: var(--red-bg); color: var(--red); }
.pill.green { background: var(--green-bg); color: var(--green); }
.pill.blue { background: var(--blue-bg); color: var(--blue); }
.pill.violet { background: var(--violet-bg); color: var(--violet); }

.layout { max-width: 1120px; margin: 0 auto; padding: 8px 32px 64px; display: grid; grid-template-columns: 190px minmax(0, 1fr); gap: 40px; }
.toc { position: sticky; top: 24px; align-self: start; padding-top: 28px; display: flex; flex-direction: column; gap: 2px; }
.toc a { display: flex; justify-content: space-between; align-items: center; color: var(--muted); text-decoration: none; font-size: 14px; font-weight: 550; padding: 6px 10px; border-radius: 8px; border-left: 3px solid transparent; }
.toc a span { font-size: 12px; color: var(--faint); font-variant-numeric: tabular-nums; }
.toc a:hover { background: var(--soft); color: var(--ink); }
.toc a.on { color: var(--ink); background: var(--panel); border-left-color: var(--violet); box-shadow: var(--shadow); }
.toc a[href="#needs"] span { color: var(--amber); font-weight: 700; }
.tools { margin-top: 14px; padding: 0 10px; }
.tools button { font: 600 12.5px var(--sans); color: var(--muted); background: none; border: 1px solid var(--line); border-radius: 7px; padding: 5px 10px; cursor: pointer; }
.tools button:hover { color: var(--ink); border-color: var(--faint); }
button:focus { outline: none; }
button:focus-visible { outline: 2px solid var(--violet); outline-offset: 2px; }

main { min-width: 0; max-width: 860px; }
section { padding-top: 30px; }
h2 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.09em; color: var(--muted); font-weight: 700; margin-bottom: 14px; display: flex; align-items: center; gap: 8px; }
h2 .count { font-size: 11.5px; letter-spacing: 0; background: var(--soft); border: 1px solid var(--line); border-radius: 999px; padding: 0 8px; color: var(--muted); }
#needs h2 { color: var(--amber); }
#needs h2 .count { background: var(--amber-bg); border-color: var(--amber-line); color: var(--amber); }

.needs { display: grid; gap: 12px; }
.need { background: var(--panel); border: 1px solid var(--line); border-left: 3px solid var(--amber-mark); border-radius: 12px; padding: 16px 20px; box-shadow: var(--shadow); }
.need.red { border-left-color: var(--red); } .need.blue { border-left-color: var(--blue); } .need.violet { border-left-color: var(--violet); }
.need header { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.need .num { width: 22px; height: 22px; border-radius: 50%; background: var(--soft); color: var(--muted); font-size: 12px; font-weight: 700; display: grid; place-items: center; flex: none; }
.need h3 { font-size: 16.5px; font-weight: 660; flex: 1 1 300px; }
.need p { margin: 8px 0 0; color: var(--muted); }
.options { margin: 12px 0 0; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.opt { font: 550 14px var(--sans); color: var(--ink); border: 1px solid var(--line); background: var(--soft); border-radius: 8px; padding: 5px 12px; cursor: pointer; transition: border-color 0.12s, background 0.12s; }
.opt:hover { border-color: var(--violet); background: var(--violet-bg); }
.opt.ok { border-color: var(--green); background: var(--green-bg); color: var(--green); }
.opt code { font-size: 0.85em; }
.options .hint { font-size: 12px; color: var(--faint); opacity: 0; transition: opacity 0.15s; }
.options:hover .hint { opacity: 1; }
.rec { display: flex; gap: 10px; align-items: baseline; color: var(--ink) !important; background: var(--violet-bg); border-radius: 8px; padding: 8px 12px; margin-top: 12px !important; font-size: 14px; }
.rec span { color: var(--violet); font-weight: 700; font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.06em; flex: none; }

.ask { margin: 0; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 16px 20px 16px 24px; font-size: 16px; position: relative; }
.ask::before { content: ""; position: absolute; left: 0; top: 14px; bottom: 14px; width: 4px; border-radius: 0 4px 4px 0; background: var(--violet); }
.who, .label { display: block; font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.07em; font-weight: 700; color: var(--faint); margin-bottom: 4px; }
.understood { margin: 16px 0 0; padding: 0 4px; }
.devs { margin-top: 18px; }
.devs h3 { font-size: 13.5px; color: var(--muted); font-weight: 650; margin-bottom: 8px; }
.devs ul, .checks, .next { list-style: none; margin: 0; padding: 0; }
.devs li { display: flex; gap: 12px; padding: 10px 0; border-top: 1px solid var(--line); }
.devs li svg { width: 18px; height: 18px; flex: none; color: var(--amber); margin-top: 3px; }
.devs li div, .checks li div, .next li div { display: flex; flex-direction: column; }
.devs li span, .checks li span, .next li span { color: var(--muted); font-size: 14px; }

.done { list-style: none; margin: 0; padding: 0; position: relative; }
.done::before { content: ""; position: absolute; left: 7px; top: 12px; bottom: 12px; width: 2px; background: var(--line); }
.done > li { display: grid; grid-template-columns: 16px minmax(0, 1fr); gap: 16px; padding-bottom: 16px; }
.dot { width: 16px; height: 16px; border-radius: 50%; background: var(--panel); border: 3px solid var(--green); margin-top: 18px; position: relative; }
.item { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 14px 18px; }
.item h3 { font-size: 16px; font-weight: 660; }
.item p { margin: 4px 0 0; color: var(--muted); }
.chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.chip { font-size: 12px; }
.ev { margin-top: 10px; border: 1px solid var(--line); border-radius: 9px; overflow: hidden; }
.ev summary { cursor: pointer; list-style: none; display: flex; align-items: center; gap: 10px; padding: 7px 12px; font-size: 13.5px; font-weight: 550; color: var(--muted); background: var(--soft); }
.ev summary::-webkit-details-marker { display: none; }
.ev summary::before { content: "▸"; color: var(--faint); transition: transform 0.15s; }
.ev[open] summary::before { transform: rotate(90deg); }
.ev summary:hover { color: var(--ink); }
.evk { font: 700 10.5px var(--mono); text-transform: uppercase; letter-spacing: 0.05em; color: var(--violet); background: var(--violet-bg); border-radius: 4px; padding: 1px 6px; }
.code { position: relative; background: var(--code-bg); border-top: 1px solid var(--line); }
.code pre { margin: 0; padding: 12px 0; overflow-x: auto; font: 12.5px/1.55 var(--mono); font-variant-ligatures: none; color: var(--code-ink); max-height: 460px; tab-size: 2; }
.ln { display: block; padding: 0 16px; white-space: pre; min-height: 1.55em; }
.ln.da { background: var(--add); color: var(--add-ink); } .ln.dd { background: var(--del); color: var(--del-ink); }
.ln.dm { color: var(--hunk); } .ln.dh { color: var(--dhead); font-weight: 600; }
.copy { position: absolute; top: 8px; right: 8px; width: 30px; height: 30px; border-radius: 7px; border: 1px solid var(--line); background: var(--panel); color: var(--muted); cursor: pointer; display: grid; place-items: center; opacity: 0; transition: opacity 0.15s; }
.copy svg { width: 16px; height: 16px; }
.code:hover .copy, .copy:focus { opacity: 1; }
.copy.ok { color: var(--green); border-color: var(--green); }

.state { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.state .col { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 14px 18px; }
.state h3 { font-size: 13.5px; color: var(--muted); font-weight: 650; margin-bottom: 6px; }
.checks li { display: flex; gap: 10px; padding: 8px 0; border-top: 1px solid var(--line); }
.checks li:first-child { border-top: 0; }
.checks svg { width: 18px; height: 18px; flex: none; margin-top: 3px; padding: 2px; border-radius: 50%; }
.checks .pass svg { color: var(--green); background: var(--green-bg); }
.checks .fail svg { color: var(--red); background: var(--red-bg); }
.checks .partial svg { color: var(--amber); background: var(--amber-bg); }
.checks .open svg { color: var(--faint); }
.empty { color: var(--faint); margin: 6px 0; font-style: italic; }

.next li { display: flex; gap: 14px; align-items: flex-start; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 12px 16px; margin-bottom: 8px; }
.step { width: 26px; height: 26px; border-radius: 50%; background: var(--violet-bg); color: var(--violet); font-weight: 750; font-size: 13px; display: grid; place-items: center; flex: none; }
.next li.blocked { border-style: dashed; }
.next li.blocked .step { background: var(--soft); color: var(--faint); }
.wait { font-style: normal; font-size: 13px; color: var(--amber); font-weight: 600; margin-top: 2px; }

.files { width: 100%; border-collapse: collapse; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; overflow: hidden; font-size: 14px; }
.files td { padding: 8px 14px; border-top: 1px solid var(--line); vertical-align: top; }
.files tr:first-child td { border-top: 0; }
.files td:first-child { width: 1%; }
.files td:nth-child(2) { white-space: nowrap; }
.files td:last-child { color: var(--muted); }
.chg { font: 700 10.5px var(--mono); text-transform: uppercase; border-radius: 4px; padding: 2px 6px; }
.chg.added { background: var(--green-bg); color: var(--green); } .chg.modified { background: var(--blue-bg); color: var(--blue); }
.chg.deleted { background: var(--red-bg); color: var(--red); } .chg.renamed { background: var(--violet-bg); color: var(--violet); }

footer { margin-top: 44px; padding-top: 16px; border-top: 1px solid var(--line); display: flex; flex-direction: column; gap: 4px; color: var(--faint); font-size: 12.5px; }
footer code { font-size: 11.5px; }

@media (max-width: 860px) {
	.layout { grid-template-columns: minmax(0, 1fr); gap: 0; padding: 0 18px 48px; }
	.toc a { gap: 6px; padding: 4px 10px; }
	.options .hint { display: none; }
	h1 { font-size: 25px; }
	.headline { font-size: 16px; }
	.need, .item, .ask { padding-left: 16px; padding-right: 16px; }
	.files td { padding: 7px 10px; }
	.wrap { padding: 24px 18px 20px; }
	.toc { position: static; flex-direction: row; flex-wrap: wrap; padding-top: 16px; }
	.tools { margin: 0; }
	.state { grid-template-columns: 1fr; }
	.files td:nth-child(2) { white-space: normal; word-break: break-all; }
}
@media print {
	.toc, .aging, .copy { display: none !important; }
	.layout { grid-template-columns: 1fr; }
	details { break-inside: avoid; }
	.code pre { max-height: none; }
}
`;
