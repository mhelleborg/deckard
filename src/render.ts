import { isFailed, isStalled, isStruggling, lastActivity, type Session } from "./sessions.js";
import { duration, formatTokens, toneOf, turnsLeft, type Gauge, type KeyModel, type Tone } from "./view.js";
import { eye } from "./logo.js";

/** Animation state shared by all keys: blink phase, a frame counter for "working" motion, and the time. */
export type Frame = { blinkOn: boolean; tick: number; now?: number };

const S = 144; // Keys render at 144x144 (the MK.2 shows 72x72; 2x keeps text crisp).
// Bahnschrift (a DIN-style face that ships with Windows 10 and 11) matches the logo's wordmark.
const FONT = "Bahnschrift, Segoe UI, Helvetica, Arial, sans-serif";
const MONO = "Consolas, Menlo, monospace";

/**
 * The theme: near-black keys tinted by status, with neon accents. Status hues keep their meaning (amber needs you,
 * green done, red failed, cyan working); only "needs you" floods the whole key, so it can be seen across a room.
 */
const TONES: Record<Tone, { bg: string; fg: string; accent: string }> = {
	idle: { bg: "#0c1117", fg: "#c3ccd6", accent: "#4d5d6e" },
	working: { bg: "#031b26", fg: "#dff8ff", accent: "#22d3ee" },
	waiting: { bg: "#7a4b00", fg: "#fff4e0", accent: "#ffb020" },
	done: { bg: "#03200f", fg: "#dcfce7", accent: "#3ddc84" },
	stalled: { bg: "#260814", fg: "#ffe4ea", accent: "#ff5c93" },
	failed: { bg: "#2e0707", fg: "#fff1f1", accent: "#ff4545" },
	allow: { bg: "#05240f", fg: "#ecfdf3", accent: "#4ade80" },
	deny: { bg: "#2b0808", fg: "#fef2f2", accent: "#ff5c5c" },
	neutral: { bg: "#0d1218", fg: "#eef2f6", accent: "#8b9bb0" },
	accent: { bg: "#170e38", fg: "#f5f3ff", accent: "#a78bfa" },
};

/** Base for keys with no status: near-black with a cold tint. */
const BASE = "#090d12";
/** Frames of plain keys (navigation, tools). */
const STEEL = "#3a4a5c";

export function renderKey(key: KeyModel, frame: Frame): string {
	switch (key.kind) {
		case "empty":
			return svg(rect("#05070a") + eye(72, 72, 112, { id: "w", opacity: 0.13, glow: false, iris: "#22d3ee", core: "#22d3ee" }));
		case "session":
			return renderSession(key.session, frame, key.inGroup, key.hint);
		case "projects":
			return renderProjectsEntry();
		case "project":
			return renderProject(key);
		case "restore":
			return renderRestoreEntry();
		case "past":
			return renderPast(key);
		case "filter":
			return renderFilter(key);
		case "restoreFolder":
			return renderRestoreFolder(key);
		case "diff":
			return renderDiff(key.stats);
		case "context":
			return renderContext(key.context);
		case "group":
			return renderGroup(key.project, key.sessions, frame);
		case "nav":
			return renderNav(key, frame);
		case "page":
			return renderPage(key.page, key.pages);
		case "banner":
			return renderBanner(key);
		case "option":
			return renderOption(key);
		case "note":
			return renderNote(key.text);
		case "screen":
			return renderScreen();
		case "end":
			return renderEnd();
		case "submit":
			return renderSubmit(key.enabled, key.label);
		case "brief":
			return renderBrief(key, frame);
	}
}

/** Whether a key's image depends on the animation frame (so it must be redrawn every tick). */
export function isAnimated(key: KeyModel): boolean {
	// Working keys move and count up; stalled keys count up.
	if (key.kind === "session") return key.session.status === "working" || (key.session.attention && key.session.status === "waiting") || briefReady(key.session) || !!key.session.compactingSince;
	if (key.kind === "brief") return key.state === "running" || key.state === "ready";
	if (key.kind === "group") return key.sessions.some((s) => s.status === "waiting" || s.status === "working");
	if (key.kind === "nav") return key.waiting > 0;
	return false;
}


export function sessionLabel(s: Session): string {
	return s.title ?? s.firstPrompt ?? s.worktree ?? s.project;
}

const VIOLET = { bg: "#4c1d95", dim: "#24124a", fg: "#f5f3ff", accent: "#c4b5fd" };

function briefReady(s: Session): boolean {
	return s.brief?.status === "ready" && !s.brief.seen;
}

/** The status line of a session key. */
export function sessionStatus(s: Session, now: number): string {
	const prompt = s.prompts[0];
	if (prompt) return prompt.kind === "question" ? "question" : `allow ${shortTool(prompt.toolName)}?`;
	if (s.compactingSince) return "compacting";
	switch (s.status) {
		case "waiting":
			return "needs you";
		case "working": {
			if (isStalled(s, now)) return `stalled ${duration(now - lastActivity(s))}`;
			if (isStruggling(s)) return `${s.failures!.count}× failed`;
			const took = s.turnStartedAt ? ` ${duration(now - s.turnStartedAt)}` : "";
			return s.tool ? `${shortTool(s.tool.name)}${took}` : `working${took}`;
		}
		case "done": {
			if (isFailed(s)) return s.error!.label;
			if (s.outcome?.needsAction) return "your call";
			if (s.background) return `done · ${s.background.count} bg`;
			return s.turnStartedAt && s.turnEndedAt ? `done ${duration(s.turnEndedAt - s.turnStartedAt)}` : "done";
		}
		case "idle":
			return "idle";
	}
}

/** Thin bar under the top strip: how full the context window is (amber from 70%, red from 85%). */
function contextBar(s: Session): string {
	if (!s.context || s.context.limit <= 0) return "";
	const f = Math.min(1, s.context.tokens / s.context.limit);
	const color = f >= 0.85 ? "#f87171" : f >= 0.7 ? "#fbbf24" : "#ffffffaa";
	// A tick where the session last auto-compacted: it will likely compact there again.
	const tick = s.context.compactAt && s.context.compactAt < s.context.limit ? `<rect x="${Math.round((S * s.context.compactAt) / s.context.limit) - 1}" y="8" width="3" height="10" fill="#ffffff"/>` : "";
	return `<rect x="0" y="10" width="${S}" height="6" fill="#00000066"/><rect x="0" y="10" width="${Math.max(3, Math.round(S * f))}" height="6" fill="${color}"/>${tick}`;
}

/** Badge with the number of running subagents: a small fork glyph and the count. */
function subagentBadge(n: number, right: number, fg: string): string {
	if (n <= 0) return "";
	const w = n > 9 ? 50 : 42;
	const x = right - w;
	return (
		`<rect x="${x}" y="19" width="${w}" height="22" rx="11" fill="#00000055"/>` +
		`<path d="M${x + 10} 24 v12 M${x + 10} 29 q0 5 8 6" stroke="${fg}" stroke-width="2.5" fill="none" stroke-linecap="round"/>` +
		`<circle cx="${x + 10}" cy="24" r="2.5" fill="${fg}"/><circle cx="${x + 19}" cy="35" r="2.5" fill="${fg}"/>` +
		text(String(n), x + w - 8, 36, 16, fg, 800, "end")
	);
}

function renderSession(s: Session, frame: Frame, inGroup = false, hint?: "screen"): string {
	const now = frame.now ?? Date.now();
	const tone = TONES[toneOf(s, now)];
	const blinkingOff = s.status === "waiting" && s.attention && !frame.blinkOn;
	const bg = blinkingOff ? "#2a1a00" : tone.bg;
	const prompt = s.prompts[0];

	let status = sessionStatus(s, now);
	let statusColor = tone.accent;
	// A new brief: the status line alternates with "brief ready" (unless a prompt needs the line).
	const flashBrief = !prompt && !hint && briefReady(s) && frame.blinkOn;
	if (flashBrief) {
		status = "brief ready";
		statusColor = VIOLET.accent;
	}
	if (hint === "screen") status = "show window";

	const top = s.worktree ? (inGroup ? s.worktree : `${s.project} · ${s.worktree}`) : s.project;
	const agents = s.subagents?.length ?? 0;
	// A finished turn nobody has looked at yet: the title shrinks to one line and what happened goes under it.
	const outcome = !hint && s.status === "done" && s.attention && !s.error ? (s.outcome?.needsAction ?? s.outcome?.summary) : undefined;
	const lines = outcome ? wrap(sessionLabel(s), 12, 1) : wrap(sessionLabel(s), 11, 3);
	const nameSize = outcome ? 20 : lines.length > 2 ? 21 : 24;
	const nameTop = outcome ? 58 : lines.length > 2 ? 60 : 66;
	const outcomeLines = outcome ? wrap(outcome, 15, 2).map((l, i) => text(l, 72, 84 + i * 21, 17, tone.fg, 500)).join("") : "";

	// Attention: a white diamond with a halo in the status colour.
	const dot =
		s.attention && (s.status !== "waiting" || frame.blinkOn)
			? `<path d="M128 18 l11 11 l-11 11 l-11 -11 z" fill="${tone.accent}" fill-opacity="0.35"/><path d="M128 21 l8 8 l-8 8 l-8 -8 z" fill="#ffffff"/>`
			: "";

	// Working: a lighter block slides along the top strip.
	const motion = s.status === "working" && !isStalled(s, now) ? `<rect x="${((frame.tick % 6) * S) / 6}" y="0" width="${S / 6}" height="10" fill="#ffffff88"/>` : "";
	const badgeRight = s.attention ? 114 : 138;
	return svg(
		rect(bg) +
			outline(tone.accent, s.attention ? 3 : 2, s.attention) +
			strip(tone.accent) +
			motion +
			contextBar(s) +
			text(ellipsis(top, (s.attention ? 12 : 15) - (agents ? 5 : 0)), 10, 35, 16, s.attention ? "#ffffffaa" : "#ffffff77", 600, "start") +
			subagentBadge(agents, badgeRight, tone.fg) +
			dot +
			lines.map((l, i) => text(l, 72, nameTop + i * (nameSize + 3), nameSize, tone.fg, 700)).join("") +
			outcomeLines +
			(briefReady(s) && !hint ? `<rect x="0" y="${S - 6}" width="${S}" height="6" fill="${VIOLET.accent}"/>` : "") +
			text(ellipsis(status, 14), 72, 132, 18, statusColor, 700),
	);
}

/** A page with lines: the brief icon. */
function docIcon(x: number, y: number, color: string, lines = 3): string {
	return (
		`<path d="M${x} ${y} h30 l12 12 v42 h-42 z" fill="none" stroke="${color}" stroke-width="5" stroke-linejoin="round"/>` +
		Array.from({ length: lines }, (_, i) => `<path d="M${x + 9} ${y + 22 + i * 10} h24" stroke="${color}" stroke-width="4" stroke-linecap="round"/>`).join("")
	);
}

function renderBrief(key: Extract<KeyModel, { kind: "brief" }>, frame: Frame): string {
	const time = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
	const age = key.age < 1 ? "just now" : key.age < 60 ? `${key.age} min ago` : `${Math.floor(key.age / 60)} h ago`;
	switch (key.state) {
		case "running": {
			// A spinner arc that moves every tick.
			const a = (frame.tick % 8) * 45;
			const arc = `<circle cx="72" cy="50" r="26" fill="none" stroke="#3b2a7a" stroke-width="8"/>` +
				`<path d="M72 24 a26 26 0 0 1 26 26" fill="none" stroke="${VIOLET.accent}" stroke-width="8" stroke-linecap="round" transform="rotate(${a} 72 50)"/>`;
			return svg(rect(VIOLET.dim) + outline("#6d28d9", 2, false) + arc + text("writing", 72, 106, 22, VIOLET.fg, 800) + text(time(key.elapsed), 72, 132, 20, VIOLET.accent, 700));
		}
		case "ready": {
			// Lit: bright and pulsing until opened.
			const on = frame.blinkOn;
			return svg(
				rect(on ? "#7c3aed" : VIOLET.bg) +
					outline("#ede9fe", on ? 6 : 3) +
					docIcon(51, 16, "#ffffff") +
					text("Brief ready", 72, 106, 22, "#ffffff", 800) +
					text("press to open", 72, 130, 16, "#ede9fe", 700),
			);
		}
		case "open":
			return svg(rect("#24124a") + outline(VIOLET.accent, 2, false) + docIcon(51, 16, VIOLET.accent) + text("Open brief", 72, 106, 22, VIOLET.fg, 800) + text(age, 72, 130, 16, VIOLET.accent, 700));
		case "stale":
			return svg(
				rect(BASE) +
					outline("#6d28d9", 3) +
					docIcon(51, 12, "#a78bfa") +
					text("Open brief", 72, 94, 22, "#f3f4f6", 800) +
					text(age, 72, 115, 15, "#a78bfa", 700) +
					text("hold: update", 72, 135, 15, "#fbbf24", 700),
			);
		case "failed":
			return svg(rect(TONES.deny.bg) + outline(TONES.deny.accent, 2, false) + docIcon(51, 16, "#fecaca") + text("Brief failed", 72, 106, 21, "#fef2f2", 800) + text("press to retry", 72, 130, 16, "#fca5a5", 700));
		case "none":
			return svg(rect(BASE) + outline("#6d28d9", 2, false) + docIcon(51, 16, "#c4b5fd") + text("Brief", 72, 106, 24, "#f3f4f6", 800) + text("walk me through", 72, 130, 15, "#a78bfa", 700));
	}
}

function renderGroup(project: string, sessions: Session[], frame: Frame): string {
	const waiting = sessions.filter((s) => s.status === "waiting").length;
	const tone = waiting ? TONES.waiting : TONES.neutral;
	const bg = waiting && !frame.blinkOn ? "#2a1a00" : tone.bg;
	const dots = sessions
		.slice(0, 8)
		.map((s, i) => `<path d="M${20 + i * 15} 116 l6 6 l-6 6 l-6 -6 z" fill="${TONES[toneOf(s, frame.now)].accent}"/>`)
		.join("");
	return svg(
		rect(bg) +
			outline(tone.accent, 2, waiting > 0) +
			glyph(FOLDER, 32, 32, 36, tone.accent, 3.5) +
			text(String(sessions.length), 130, 46, 34, tone.fg, 800, "end") +
			wrap(project, 11, 2)
				.map((l, i) => text(l, 12, 82 + i * 24, 22, tone.fg, 700, "start"))
				.join("") +
			dots,
	);
}

/** Colour for plan usage: calm, amber from 70%, red from 90%. */
function usageColor(f: number): string {
	return f >= 0.9 ? "#f87171" : f >= 0.7 ? "#fbbf24" : "#7dd3fc";
}

/** A thin bar along the bottom of a key: how much of the plan's fullest window is used. */
function usageBar(g: Gauge): string {
	const f = Math.min(1, Math.max(0, g.fraction));
	return `<rect x="0" y="${S - 6}" width="${S}" height="6" fill="#00000088"/><rect x="0" y="${S - 6}" width="${Math.max(3, Math.round(S * f))}" height="6" fill="${usageColor(f)}"/>`;
}

function renderNav(key: Extract<KeyModel, { kind: "nav" }>, frame: Frame): string {
	if (key.icon === "back") return svg(rect(BASE) + outline(STEEL, 2, false) + glyph(BACK, 72, 50, 80, "#e5e9ef", 8) + label("back", 72, 120, 20, "#8b9bb0"));
	// Home's key 0: the Deckard eye, its iris in the colour of what most needs you, with exit marked in the corner.
	const iris = key.waiting > 0 ? (frame.blinkOn ? "#ffb020" : "#7a4b00") : key.done > 0 ? "#3ddc84" : "#22d3ee";
	const counts =
		key.waiting > 0
			? text(`${key.waiting} need you`, 72, 104, 20, frame.blinkOn ? "#ffb020" : "#ffe2a8", 700)
			: key.done > 0
				? text(`${key.done} done`, 72, 104, 20, "#3ddc84", 700)
				: label("all clear", 72, 104, 17, "#6b7d90");
	// With plan usage known, the line under the counts shows it instead of "exit" (the corner glyph still says exit).
	const bottom = key.usage ? text(key.usage.text, 72, 128, 16, usageColor(key.usage.fraction), 700) + usageBar(key.usage) : label("exit", 72, 130, 15, "#6b7d90");
	return svg(
		rect(BASE) +
			outline(key.waiting > 0 ? "#ffb020" : "#22d3ee", 2, key.waiting > 0 && frame.blinkOn) +
			eye(72, 48, 118, { id: "h", iris, core: key.waiting > 0 && frame.blinkOn ? "#fff1c2" : undefined, arcs: false }) +
			glyph(EXIT, 124, 18, 18, "#6b7d90", 2.5) +
			counts +
			bottom,
	);
}

function renderPage(page: number, pages: number): string {
	return svg(
		rect(BASE) +
			outline(STEEL, 2, false) +
			`<path d="M42 30 L74 56 L42 82 M68 30 L100 56 L68 82" stroke="#22d3ee" stroke-opacity="0.2" stroke-width="18" fill="none" stroke-linejoin="miter"/>` +
			`<path d="M42 30 L74 56 L42 82 M68 30 L100 56 L68 82" stroke="#22d3ee" stroke-width="9" fill="none" stroke-linejoin="miter"/>` +
			text(`${page + 1} / ${pages}`, 72, 122, 24, "#8b9bb0", 700, "middle", MONO),
	);
}

function renderOption(key: Extract<KeyModel, { kind: "option" }>): string {
	const tone = TONES[key.tone];
	const lines = wrap(key.label, 9, key.sub ? 2 : 3);
	const size = lines.length > 2 ? 22 : lines.length > 1 ? 25 : key.label.length > 6 ? 28 : 34;
	const top = (key.sub ? 60 : 78) - ((lines.length - 1) * (size + 4)) / 2;
	const check = key.multi
		? `<rect x="104" y="12" width="28" height="28" rx="6" fill="${key.selected ? tone.accent : "none"}" stroke="${tone.accent}" stroke-width="4"/>` +
			(key.selected ? `<path d="M110 26 l6 7 l11 -13" stroke="#111" stroke-width="4" fill="none"/>` : "")
		: "";
	return svg(
		rect(tone.bg) +
			outline(tone.accent, key.selected ? 8 : 3) +
			(key.index > 0 ? text(String(key.index), 14, 34, 20, tone.accent, 800, "start") : "") +
			check +
			lines.map((l, i) => text(l, 72, top + i * (size + 4), size, tone.fg, 800)).join("") +
			(key.sub
				? wrap(key.sub, 14, 2)
						.map((l, i) => text(l, 72, 108 + i * 18, 15, tone.accent, 600, "middle", MONO))
						.join("")
				: ""),
	);
}

function renderNote(value: string): string {
	const big = value.length <= 40;
	const size = big ? 21 : 17;
	const lines = wrap(value, big ? 11 : 14, big ? 5 : 6);
	return svg(
		rect("#0a0e13") +
			`<path d="M64 0 H80 L76 6 H68 Z" fill="#22d3ee" fill-opacity="0.5"/>` +
			lines.map((l, i) => text(l, 10, 30 + i * (size + 5), size, "#cbd5e1", 500, "start")).join(""),
	);
}

/** Home's last key: into the projects view, to start a new session. */
function renderProjectsEntry(): string {
	return svg(
		rect("#04201f") +
			outline("#2dd4bf", 3) +
			`<path d="M72 28 v52 M46 54 h52" stroke="#2dd4bf" stroke-opacity="0.25" stroke-width="20"/>` +
			`<path d="M72 28 v52 M46 54 h52" stroke="#ccfbf1" stroke-width="10"/>` +
			text("new", 72, 112, 22, "#ccfbf1", 700) +
			label("session", 72, 134, 15, "#5eead4"),
	);
}

const INDIGO = { bg: "#110f33", strip: "#818cf8", fg: "#eef2ff", accent: "#a5b4fc" };

/**
 * A line glyph drawn on a 24-unit grid, centred at cx, cy and `size` px wide. `width` is the stroke in px, so a
 * glyph keeps the same weight at any size.
 */
function glyph(d: string, cx: number, cy: number, size: number, color: string, width: number): string {
	const k = size / 24;
	return (
		`<g transform="translate(${cx - size / 2} ${cy - size / 2}) scale(${k})">` +
		`<path d="${d}" fill="none" stroke="${color}" stroke-width="${(width / k).toFixed(2)}" stroke-linecap="round" stroke-linejoin="round"/></g>`
	);
}

/** A clock face whose rim turns back on itself: history, resume a past session. */
const HISTORY = "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8 M3 3v5h5 M12 7v5l4 2";
/** A clockwise circular arrow: compaction. */
const CYCLE = "M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8 M21 3v5h-5";
/** A door with an arrow leaving it: exit. */
const EXIT = "M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4 M8 7l-5 5 5 5 M3 12h12";
/** An arrow pointing left: back. */
const BACK = "M19 12H5 M12 19l-7-7 7-7";
/** A power symbol: end a session. */
const POWER = "M12 2v10 M18.36 6.64a9 9 0 1 1-12.73 0";
/** A folder. */
const FOLDER = "M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z";

function resumeIcon(cx: number, cy: number, size: number, color: string, width: number): string {
	return glyph(HISTORY, cx, cy, size, color, width);
}

/** "now", "12m", "3h", "5d" ago. */
function ago(min: number): string {
	if (min < 1) return "just now";
	if (min < 60) return `${min}m ago`;
	if (min < 48 * 60) return `${Math.floor(min / 60)}h ago`;
	return `${Math.floor(min / 1440)}d ago`;
}

/** Home's key next to New session: into the restore view, to resume a past session. */
function renderRestoreEntry(): string {
	return svg(
		rect(INDIGO.bg) +
			outline(INDIGO.strip, 3) +
			resumeIcon(72, 52, 60, INDIGO.strip, 18).replace("<path", `<path stroke-opacity="0.22"`) +
			resumeIcon(72, 52, 60, INDIGO.fg, 7) +
			text("restore", 72, 112, 22, INDIGO.fg, 700) +
			label("session", 72, 134, 15, INDIGO.accent),
	);
}

/** A past session in the restore view: project, title, how long ago. */
function renderPast(key: Extract<KeyModel, { kind: "past" }>): string {
	const top = key.worktree ? `${key.project} · ${key.worktree}` : key.project;
	const lines = wrap(key.title, 12, 3);
	const size = lines.length > 2 ? 19 : 22;
	const first = lines.length > 2 ? 60 : 68;
	return svg(
		rect(INDIGO.bg) +
			outline(INDIGO.strip, 2, false) +
			strip(INDIGO.strip) +
			text(ellipsis(top, 12), 10, 35, 16, "#ffffff88", 600, "start") +
			resumeIcon(124, 29, 22, INDIGO.accent, 3) +
			lines.map((l, i) => text(l, 72, first + i * (size + 3), size, INDIGO.fg, 700)).join("") +
			text(ago(key.age), 72, 132, 17, INDIGO.accent, 700),
	);
}

/** The restore view's folder filter. */
function renderFilter(key: Extract<KeyModel, { kind: "filter" }>): string {
	// A funnel.
	const funnel = `<path d="M44 20 h56 l-21 25 v19 l-14 8 v-27 z" fill="${key.folder ? INDIGO.strip : "none"}" stroke="${INDIGO.accent}" stroke-width="5" stroke-linejoin="round"/>`;
	const label = key.folder ?? "all folders";
	const lines = wrap(label, 12, 2);
	return svg(
		rect(BASE) +
			outline(STEEL, 2, false) +
			funnel +
			lines.map((l, i) => text(l, 72, (lines.length > 1 ? 96 : 104) + i * 22, 20, "#f3f4f6", 800)).join("") +
			text(`${key.count} past`, 72, 136, 15, INDIGO.accent, 700),
	);
}

/** A choice in the restore folder picker. */
function renderRestoreFolder(key: Extract<KeyModel, { kind: "restoreFolder" }>): string {
	const { lines, size } = folderName(key.name ?? "All folders", 2);
	const parent = key.parent ? key.parent.replace(/\\/g, "/").split("/").filter(Boolean).slice(-2).join("/") : "";
	return svg(
		rect(key.selected ? "#2a2672" : INDIGO.bg) +
			strip(INDIGO.strip) +
			(key.selected ? outline(INDIGO.fg, 4) : "") +
			lines.map((l, i) => text(l, 72, (lines.length > 1 ? 58 : 70) + i * (size + 5), size, INDIGO.fg, 800)).join("") +
			(parent ? text(ellipsis(parent, 16), 72, 110, 14, INDIGO.accent, 600, "middle", MONO) : "") +
			text(`${key.count} past`, 72, 134, 16, INDIGO.accent, 700),
	);
}

/** A folder name over up to `max` lines, broken at camel humps and punctuation rather than mid-word. */
function folderName(name: string, max: number): { lines: string[]; size: number } {
	const size = name.length <= 9 ? 25 : name.length <= 11 ? 21 : 18;
	// The break points are marked so the inserted spaces can be taken out again.
	const SOFT = "\u0001";
	const soft = name.replace(/([a-z0-9])([A-Z])/g, `$1${SOFT} $2`).replace(/([._-])(?=.)/g, `$1${SOFT} `);
	const perLine = Math.floor(126 / (size * 0.6));
	const lines = name.length <= perLine ? [name] : wrap(soft, perLine, max).map((l) => l.replaceAll(`${SOFT} `, "").replaceAll(SOFT, ""));
	return { lines, size };
}

/** A project folder in the projects view. */
function renderProject(key: Extract<KeyModel, { kind: "project" }>): string {
	const { lines, size } = folderName(key.name, 3);
	const parent = key.parent.replace(/\\/g, "/").split("/").filter(Boolean).slice(-2).join("/");
	return svg(
		rect("#04201f") +
			outline("#2dd4bf", 2, false) +
			strip("#2dd4bf") +
			// "+" badge: this starts something new.
			`<path d="M122 18 l14 14 l-14 14 l-14 -14 z" fill="#2dd4bf"/><path d="M122 26 v12 M116 32 h12" stroke="#04201f" stroke-width="4"/>` +
			(key.pinned ? `<path d="M14 22 h14 v20 l-7 -5 l-7 5 z" fill="#5eead4"/>` : "") +
			lines.map((l, i) => text(l, 72, ([76, 64, 56][lines.length - 1] ?? 56) + i * (size + 5), size, "#f0fdfa", 800)).join("") +
			text(ellipsis(parent, 16), 72, 116, 14, "#5eead4", 600, "middle", MONO) +
			(key.live ? text(`${key.live} open`, 72, 136, 15, "#99f6e4", 700) : ""),
	);
}

/** Colour for a context fill fraction: calm, amber from 70%, red from 85%. */
function contextColor(f: number): string {
	return f >= 0.85 ? "#f87171" : f >= 0.7 ? "#fbbf24" : "#7dd3fc";
}

/**
 * Session menu: the context window. Percentage, tokens of window, a sparkline of its size after each reply (scaled
 * to the window, so drops are compactions), the compaction count, and how many turns are likely left.
 */
function renderContext(c: NonNullable<Extract<KeyModel, { kind: "context" }>["context"]>): string {
	const f = Math.min(1, c.tokens / c.limit);
	const color = contextColor(f);
	const left = turnsLeft(c);

	// Sparkline box: x 10..134, y 92..114.
	const [x0, x1, y0, y1] = [10, 134, 92, 114];
	const h = c.history ?? [];
	// Scaled to the session's own range (with the compaction line in view), so growth and drops show; the
	// percentage above already says how full the window is.
	const top = Math.min(c.limit, Math.max(c.compactAt ?? 0, c.tokens, ...h) * 1.15) || c.limit;
	const yOf = (v: number) => y1 - (Math.min(v, top) / top) * (y1 - y0);
	let spark = `<rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" fill="#03070b" stroke="#1d2a36" stroke-width="1"/>`;
	if (c.compactAt && c.compactAt < top) {
		spark += `<path d="M${x0} ${yOf(c.compactAt).toFixed(1)} H${x1}" stroke="#ffffff55" stroke-width="1.5" stroke-dasharray="4 3"/>`;
	}
	if (h.length >= 2) {
		const step = (x1 - x0) / (h.length - 1);
		const pts = h.map((v, i) => `${(x0 + i * step).toFixed(1)},${yOf(v).toFixed(1)}`);
		spark += `<path d="M${pts.join(" L")} L${x1},${y1} L${x0},${y1} Z" fill="${color}33"/>`;
		spark += `<polyline points="${pts.join(" ")}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round"/>`;
	}

	// Compactions: a small circular arrow and the count, top right.
	const compacts = c.compactions
		? glyph(CYCLE, 110, 22, 18, "#a5b4fc", 2.5) +
			text(String(c.compactions), 134, 28, 16, "#a5b4fc", 800, "end")
		: "";
	// About 15 characters fit. Without a growth estimate yet: the model.
	const bottom = left
		? left.turns === 0
			? left.until === "compact"
				? "compact due"
				: "nearly full"
			: `${left.turns > 99 ? "99+" : `~${left.turns}`} turn${left.turns === 1 ? "" : "s"} left`
		: (c.model?.replace(/^claude-/, "") ?? "");
	return svg(
		rect(BASE) +
			outline(STEEL, 2, false) +
			label("context", 10, 28, 14, "#8b9bb0", "start") +
			compacts +
			text(`${Math.round(f * 100)}%`, 72, 68, 36, color, 800) +
			text(`${formatTokens(c.tokens)} / ${formatTokens(c.limit)}`, 72, 86, 14, "#cbd5e1", 600, "middle", MONO) +
			spark +
			text(bottom, 72, 134, 15, left && left.turns <= 3 ? "#fbbf24" : "#9ca3af", 700),
	);
}

/** Session menu: open a page with the session's uncommitted changes. */
function renderDiff(stats?: { added?: number; removed?: number }): string {
	const lines = stats && (stats.added || stats.removed) ? `+${stats.added ?? 0} −${stats.removed ?? 0}` : undefined;
	return svg(
		rect(BASE) +
			outline(STEEL, 2, false) +
			`<path d="M30 18 H104 L114 28 V94 H40 L30 84 Z" fill="#05080c" stroke="#2c3b4b" stroke-width="3"/>` +
			`<rect x="38" y="30" width="68" height="12" rx="3" fill="#15402a"/><path d="M44 36 h10 M49 31 v10" stroke="#4ade80" stroke-width="3"/>` +
			`<rect x="38" y="50" width="68" height="12" rx="3" fill="#4a1d1d"/><path d="M44 56 h10" stroke="#f87171" stroke-width="3"/>` +
			`<rect x="38" y="70" width="68" height="12" rx="3" fill="#15402a"/><path d="M44 76 h10 M49 71 v10" stroke="#4ade80" stroke-width="3"/>` +
			text("Diff", 72, 120, 24, "#f3f4f6", 800) +
			(lines ? text(lines, 72, 138, 15, "#9ca3af", 700, "middle", MONO) : text("changes", 72, 138, 15, "#9ca3af", 700)),
	);
}

function renderScreen(): string {
	return svg(
		rect(BASE) +
			outline(STEEL, 2, false) +
			`<path d="M30 26 H104 L114 36 V82 H40 L30 72 Z" fill="none" stroke="#22d3ee" stroke-opacity="0.22" stroke-width="16"/>` +
			`<path d="M30 26 H104 L114 36 V82 H40 L30 72 Z" fill="none" stroke="#e5e9ef" stroke-width="6"/>` +
			`<path d="M58 98 h28 M72 84 v14" stroke="#e5e9ef" stroke-width="6"/>` +
			label("screen", 72, 128, 18, "#8b9bb0"),
	);
}

/** The session menu's End key: a power symbol in red, quiet until pressed (the confirmation is the loud one). */
function renderEnd(): string {
	const red = TONES.deny.accent;
	return svg(
		rect(BASE) +
			outline(STEEL, 2, false) +
			glyph(POWER, 72, 54, 64, red, 18).replace("<path", `<path stroke-opacity="0.22"`) +
			glyph(POWER, 72, 54, 64, "#ffd4d4", 7) +
			text("end", 72, 116, 22, "#ffd4d4", 700) +
			label("session", 72, 136, 15, red),
	);
}

function renderSubmit(enabled: boolean, label: string): string {
	const tone = enabled ? TONES.allow : TONES.idle;
	return svg(
		rect(tone.bg) +
			outline(tone.accent, enabled ? 3 : 2, enabled) +
			(enabled ? `<path d="M44 66 l20 20 l38 -42" stroke="${tone.accent}" stroke-opacity="0.25" stroke-width="22" fill="none"/>` : "") +
			`<path d="M44 66 l20 20 l38 -42" stroke="${enabled ? "#ecfdf3" : "#4d5d6e"}" stroke-width="11" fill="none" stroke-linejoin="miter"/>` +
			text(label, 72, 128, 26, tone.fg, 800),
	);
}

/**
 * A banner spreads text over several keys. Words never straddle a key: the physical gap between keys would cut
 * them in half, so text flows key by key like newspaper columns, at the largest size that fits.
 */
const bannerCache = new Map<string, { boxes: string[][]; size: number }>();

function renderBanner(key: Extract<KeyModel, { kind: "banner" }>): string {
	const tone = TONES[key.tone];
	const boxes = key.slices * key.rows;
	const cacheKey = `${key.id}|${key.text}|${key.heading}|${!!key.corner}|${boxes}|${key.mono}`;
	let layout = bannerCache.get(cacheKey);
	if (!layout) {
		layout = flowText(key.text, boxes, !!key.heading, key.mono ? 22 : 30, key.mono ? 0.62 : 0.56, !!key.corner);
		bannerCache.set(cacheKey, layout);
		if (bannerCache.size > 200) bannerCache.delete(bannerCache.keys().next().value!);
	}
	const lines = layout.boxes[key.slice] ?? [];
	const first = key.slice === 0 && !!key.heading;
	const corner = !!key.corner && key.slice === key.slices - 1;
	const y0 = (first || corner ? HEADING_H : 12) + layout.size;
	return svg(
		rect(tone.bg) +
			strip(tone.accent, 8) +
			(first ? text(ellipsis(key.heading!, 13), 10, 34, 18, tone.accent, 700, "start") : "") +
			(corner ? text(key.corner!, 134, 34, 18, tone.accent, 800, "end") : "") +
			lines.map((l, i) => text(l, 10, y0 + i * (layout!.size + 4), layout!.size, tone.fg, 600, "start", key.mono ? MONO : FONT)).join(""),
	);
}

const HEADING_H = 46;

/**
 * Flow words through `boxes` key-sized boxes, picking the largest font size that fits everything. The heading
 * takes the top of the first box, and the corner text the top of the last.
 */
export function flowText(value: string, boxes: number, heading: boolean, maxSize = 30, charWidth = 0.56, corner = false): { boxes: string[][]; size: number } {
	const words = value.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
	let result: { boxes: string[][]; size: number } | undefined;
	for (const size of [30, 26, 23, 20, 18, 16, 14].filter((x) => x <= maxSize)) {
		const perLine = Math.floor((S - 16) / (size * charWidth));
		const linesIn = (box: number) => Math.floor((S - ((box === 0 && heading) || (box === boxes - 1 && corner) ? HEADING_H : 12) - 6) / (size + 4));
		const out: string[][] = Array.from({ length: boxes }, () => []);
		let box = 0;
		let cur = "";
		let overflow = false;
		const pushLine = () => {
			while (box < boxes && out[box].length >= linesIn(box)) box++;
			if (box >= boxes) {
				overflow = true;
				return;
			}
			out[box].push(cur);
			cur = "";
		};
		// Prefer a smaller size over breaking a normal word; only long tokens (paths, flags) may break.
		if (size > 16 && words.some((w) => w.length > perLine && w.length <= 2 * perLine)) continue;
		for (let w of words) {
			while (w.length > perLine) {
				if (cur) pushLine();
				cur = w.slice(0, perLine);
				pushLine();
				w = w.slice(perLine);
			}
			if (!cur) cur = w;
			else if (cur.length + 1 + w.length <= perLine) cur += " " + w;
			else {
				pushLine();
				cur = w;
			}
			if (overflow) break;
		}
		if (cur && !overflow) pushLine();
		result = { boxes: out, size };
		if (!overflow) return result;
	}
	// Smallest size still overflows: ellipsise the last line.
	const last = result!.boxes.findLast((b) => b.length > 0);
	if (last) last[last.length - 1] = ellipsis(last[last.length - 1] + " …", Math.floor((S - 16) / (14 * 0.56)));
	return result!;
}

/** Word-wrap to at most maxLines of maxChars, breaking long words, ellipsising the remainder. */
export function wrap(value: string, maxChars: number, maxLines: number): string[] {
	const words = value.replace(/\s+/g, " ").trim().split(" ");
	const lines: string[] = [];
	let cur = "";
	const push = () => {
		if (cur) lines.push(cur);
		cur = "";
	};
	for (let w of words) {
		while (w.length > maxChars) {
			if (cur) push();
			lines.push(w.slice(0, maxChars));
			w = w.slice(maxChars);
		}
		if (!cur) cur = w;
		else if (cur.length + 1 + w.length <= maxChars) cur += " " + w;
		else {
			push();
			cur = w;
		}
	}
	push();
	if (lines.length > maxLines) {
		const kept = lines.slice(0, maxLines);
		kept[maxLines - 1] = ellipsis(kept[maxLines - 1] + " …", maxChars);
		return kept;
	}
	return lines.length ? lines : [""];
}

function ellipsis(value: string, max: number): string {
	return value.length <= max ? value : value.slice(0, max - 1).trimEnd() + "…";
}

function shortTool(name: string): string {
	return name.startsWith("mcp__") ? "tool" : name.length > 8 ? name.slice(0, 7) + "…" : name;
}

/** A key's background: the fill, darkening towards the bottom, under faint scan lines. */
function rect(fill: string): string {
	return `<rect width="${S}" height="${S}" fill="${fill}"/><rect width="${S}" height="${S}" fill="url(#shade)"/><path d="${SCAN}" stroke="#ffffff" stroke-opacity="0.035" stroke-width="1"/>`;
}

const SCAN = Array.from({ length: S / 6 }, (_, i) => `M0 ${i * 6 + 3}H${S}`).join("");
const CUT = 14;

/** The key's outline with two cut corners (top left, bottom right), inset by `inset`. */
function chamfer(inset: number, cut = CUT): string {
	const a = inset;
	const b = S - inset;
	return `M${a + cut} ${a} H${b} V${b - cut} L${b - cut} ${b} H${a} V${a + cut} Z`;
}

/** A neon frame: a bright line, over a wider faint one that reads as glow when `glow` is set. */
function outline(color: string, width = 3, glow = true): string {
	const inset = width / 2 + 1;
	return (
		(glow ? `<path d="${chamfer(inset + 2)}" fill="none" stroke="${color}" stroke-opacity="0.22" stroke-width="${width + 6}"/>` : "") +
		`<path d="${chamfer(inset)}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linejoin="miter"/>` +
		// Corner brackets on the two square corners.
		`<path d="M${S - 26} 1.5 H${S - 1.5} V26 M1.5 ${S - 26} V${S - 1.5} H26" fill="none" stroke="${color}" stroke-width="${width + 1}"/>`
	);
}

/** The status strip along the top, cut at the left to follow the frame, with a faint glow under it. */
function strip(color: string, h = 10): string {
	return `<path d="M${CUT} 0 H${S} V${h} H${CUT - h} Z" fill="${color}"/><rect y="${h}" width="${S}" height="3" fill="${color}" fill-opacity="0.25"/>`;
}

/** A small label: upper case, tracked out. Keep these to short words (about 9 letters). */
function label(value: string, x: number, y: number, size: number, fill: string, anchor: "middle" | "start" | "end" = "middle"): string {
	return `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="600" fill="${fill}" text-anchor="${anchor}" letter-spacing="${(size * 0.12).toFixed(1)}">${escapeXml(value.toUpperCase())}</text>`;
}

function text(value: string, x: number, y: number, size: number, fill: string, weight: number, anchor: "middle" | "start" | "end" = "middle", family = FONT): string {
	return `<text x="${x}" y="${y}" font-family="${family}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${escapeXml(value)}</text>`;
}

function escapeXml(s: string): string {
	return s.replace(/[<>&"']/g, (ch) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[ch]!);
}

/** Shared gradients: `shade` darkens a key towards the bottom. */
const DEFS = `<defs><linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.45"/></linearGradient></defs>`;

function svg(body: string): string {
	return svgView(body, 0, 0);
}

function svgView(body: string, x: number, y: number): string {
	const doc = `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="${x} ${y} ${S} ${S}">${DEFS}${body}</svg>`;
	return `data:image/svg+xml,${encodeURIComponent(doc)}`;
}

/** Inbox key (for the user's own profile): sessions needing you, at a glance. */
export function renderInbox(
	c: { waiting: number; done: number; failed?: number; working: number; stalled?: number; total: number; briefs?: number },
	frame: Frame,
	usage?: Gauge,
): string {
	const image = inboxFace(c, frame, usage);
	if (!usage) return image;
	// Plan usage: a bar along the bottom in every state (the idle face also says it in words).
	const doc = decodeURIComponent(image.slice("data:image/svg+xml,".length));
	return `data:image/svg+xml,${encodeURIComponent(doc.replace("</svg>", `${usageBar(usage)}</svg>`))}`;
}

function inboxFace(
	c: { waiting: number; done: number; failed?: number; working: number; stalled?: number; total: number; briefs?: number },
	frame: Frame,
	usage?: Gauge,
): string {
	const on = frame.blinkOn;
	// Something to report: the eye shrinks to the top, its iris in the state's colour, over a count and a label.
	const report = (bg: string, accent: string, fg: string, count: string, what: string, pulse: boolean, glowing = pulse) =>
		svg(
			rect(bg) +
				outline(accent, 3, glowing) +
				eye(72, 36, 104, { id: "i", iris: pulse && !on ? "#3a2a10" : accent, core: pulse && !on ? accent : "#fff6d6", arcs: false }) +
				text(count, 72, 100, 44, fg, 700) +
				label(what, 72, 126, what.length > 8 ? 15 : 17, accent),
		);
	if (c.waiting > 0) return report(on ? "#7a4b00" : "#2a1800", "#ffb020", "#fff4e0", String(c.waiting), "need you", true, on);
	if (c.failed) return report(TONES.failed.bg, TONES.failed.accent, TONES.failed.fg, String(c.failed), "failed", false);
	if (c.briefs) return report(on ? "#4c1d95" : VIOLET.dim, VIOLET.accent, "#ffffff", String(c.briefs), c.briefs === 1 ? "brief ready" : "briefs", true, on);
	if (c.done > 0) return report(TONES.done.bg, TONES.done.accent, TONES.done.fg, String(c.done), "done", false);
	if (c.stalled) return report(TONES.stalled.bg, TONES.stalled.accent, TONES.stalled.fg, String(c.stalled), "stalled", false);
	// All clear: the full logo with a calm cyan iris.
	const sub = c.working > 0 ? `${c.working} working` : c.total > 0 ? `${c.total} idle` : "no sessions";
	return svg(
		rect(BASE) +
			outline("#22d3ee", 2, false) +
			eye(72, usage ? 52 : 58, usage ? 116 : 124, { id: "i", iris: "#22d3ee", core: "#e6fdff" }) +
			(usage
				? label(sub, 72, 112, 15, "#8b9bb0") + text(usage.text, 72, 130, 16, usageColor(usage.fraction), 700)
				: label(sub, 72, 128, 16, "#8b9bb0")),
	);
}
