import type { Session, SessionStatus } from "./sessions.js";
import type { KeyModel, Tone } from "./view.js";

/** Animation state shared by all keys: blink phase and a frame counter for "working" dots. */
export type Frame = { blinkOn: boolean; tick: number };

const S = 144; // Keys render at 144x144 (the MK.2 shows 72x72; 2x keeps text crisp).
const FONT = "Segoe UI, Helvetica, Arial, sans-serif";
const MONO = "Consolas, Menlo, monospace";

const TONES: Record<Tone, { bg: string; fg: string; accent: string }> = {
	idle: { bg: "#1f2933", fg: "#cbd2d9", accent: "#52606d" },
	working: { bg: "#0b3c5d", fg: "#e1effe", accent: "#3fa9f5" },
	waiting: { bg: "#7a4b00", fg: "#fff4e0", accent: "#ffb020" },
	done: { bg: "#14532d", fg: "#e3fcec", accent: "#3ddc84" },
	allow: { bg: "#166534", fg: "#ecfdf3", accent: "#4ade80" },
	deny: { bg: "#7f1d1d", fg: "#fef2f2", accent: "#f87171" },
	neutral: { bg: "#1f2937", fg: "#f3f4f6", accent: "#9ca3af" },
	accent: { bg: "#3b2a7a", fg: "#f5f3ff", accent: "#a78bfa" },
};

export function renderKey(key: KeyModel, frame: Frame): string {
	switch (key.kind) {
		case "empty":
			return svg(`<rect width="${S}" height="${S}" fill="#0d1117"/>`);
		case "session":
			return renderSession(key.session, frame, key.inGroup, key.hint);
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
		case "submit":
			return renderSubmit(key.enabled, key.label);
		case "brief":
			return renderBrief(key, frame);
	}
}

/** Whether a key's image depends on the animation frame (so it must be redrawn every tick). */
export function isAnimated(key: KeyModel): boolean {
	if (key.kind === "session") return key.session.status === "working" || (key.session.attention && key.session.status === "waiting") || briefReady(key.session);
	if (key.kind === "brief") return key.state === "running" || key.state === "ready";
	if (key.kind === "group") return key.sessions.some((s) => s.status === "waiting" || s.status === "working");
	if (key.kind === "nav") return key.waiting > 0;
	return false;
}

const STATUS_TEXT: Record<SessionStatus, string> = { idle: "idle", working: "working", waiting: "needs you", done: "done" };

export function sessionLabel(s: Session): string {
	return s.title ?? s.firstPrompt ?? s.worktree ?? s.project;
}

const VIOLET = { bg: "#4c1d95", dim: "#24124a", fg: "#f5f3ff", accent: "#c4b5fd" };

function briefReady(s: Session): boolean {
	return s.brief?.status === "ready" && !s.brief.seen;
}

function renderSession(s: Session, frame: Frame, inGroup = false, hint?: "screen"): string {
	const tone = TONES[s.status];
	const blinkingOff = s.status === "waiting" && s.attention && !frame.blinkOn;
	const bg = blinkingOff ? "#2a1a00" : tone.bg;
	const prompt = s.prompts[0];

	let status = STATUS_TEXT[s.status];
	let statusColor = tone.accent;
	if (prompt) status = prompt.kind === "question" ? "question" : `allow ${shortTool(prompt.toolName)}?`;
	if (s.status === "working") status = "working" + ".".repeat(1 + (frame.tick % 3));
	// A new brief: the status line alternates with "brief ready" (unless a prompt needs the line).
	const flashBrief = !prompt && !hint && briefReady(s) && frame.blinkOn;
	if (flashBrief) {
		status = "brief ready";
		statusColor = VIOLET.accent;
	}
	if (hint === "screen") status = "show window";

	const top = s.worktree ? (inGroup ? s.worktree : `${s.project} · ${s.worktree}`) : s.project;
	const lines = wrap(sessionLabel(s), 11, 3);
	const nameSize = lines.length > 2 ? 21 : 24;
	const nameTop = lines.length > 2 ? 60 : 66;

	const dot =
		s.attention && (s.status !== "waiting" || frame.blinkOn)
			? `<circle cx="128" cy="25" r="9" fill="#ffffff" stroke="#000000" stroke-opacity="0.35" stroke-width="3"/>`
			: "";

	return svg(
		rect(bg) +
			`<rect width="${S}" height="10" fill="${tone.accent}"/>` +
			text(ellipsis(top, s.attention ? 12 : 15), 10, 31, 16, s.attention ? "#ffffffaa" : "#ffffff77", 600, "start") +
			dot +
			lines.map((l, i) => text(l, 72, nameTop + i * (nameSize + 3), nameSize, tone.fg, 700)).join("") +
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
			return svg(rect(VIOLET.dim) + arc + text("writing", 72, 106, 22, VIOLET.fg, 800) + text(time(key.elapsed), 72, 132, 20, VIOLET.accent, 700));
		}
		case "ready": {
			// Lit: bright and pulsing until opened.
			const on = frame.blinkOn;
			return svg(
				rect(on ? "#7c3aed" : VIOLET.bg) +
					`<rect x="4" y="4" width="136" height="136" rx="16" fill="none" stroke="#ede9fe" stroke-width="${on ? 8 : 4}"/>` +
					docIcon(51, 16, "#ffffff") +
					text("Brief ready", 72, 106, 22, "#ffffff", 800) +
					text("press to open", 72, 130, 16, "#ede9fe", 700),
			);
		}
		case "open":
			return svg(rect("#3b2a7a") + docIcon(51, 16, VIOLET.accent) + text("Open brief", 72, 106, 22, VIOLET.fg, 800) + text(age, 72, 130, 16, VIOLET.accent, 700));
		case "stale":
			return svg(
				rect("#1f2937") +
					`<rect x="3" y="3" width="138" height="138" rx="14" fill="none" stroke="#6d28d9" stroke-width="3"/>` +
					docIcon(51, 16, "#a78bfa") +
					text("Update brief", 72, 106, 21, "#f3f4f6", 800) +
					text(`last ${age}`, 72, 130, 16, "#a78bfa", 700),
			);
		case "failed":
			return svg(rect("#7f1d1d") + docIcon(51, 16, "#fecaca") + text("Brief failed", 72, 106, 21, "#fef2f2", 800) + text("press to retry", 72, 130, 16, "#fca5a5", 700));
		case "none":
			return svg(rect("#1f2937") + docIcon(51, 16, "#c4b5fd") + text("Brief", 72, 106, 24, "#f3f4f6", 800) + text("walk me through", 72, 130, 15, "#a78bfa", 700));
	}
}

function renderGroup(project: string, sessions: Session[], frame: Frame): string {
	const waiting = sessions.filter((s) => s.status === "waiting").length;
	const tone = waiting ? TONES.waiting : TONES.neutral;
	const bg = waiting && !frame.blinkOn ? "#2a1a00" : tone.bg;
	const dots = sessions
		.slice(0, 8)
		.map((s, i) => `<circle cx="${20 + i * 15}" cy="122" r="5.5" fill="${TONES[s.status].accent}"/>`)
		.join("");
	return svg(
		rect(bg) +
			// folder tab
			`<path d="M10 22 h40 l10 10 h74 v4 h-124 z" fill="${tone.accent}"/>` +
			text(String(sessions.length), 120, 62, 30, tone.fg, 800, "end") +
			wrap(project, 11, 2)
				.map((l, i) => text(l, 12, 70 + i * 25, 22, tone.fg, 700, "start"))
				.join("") +
			dots,
	);
}

function renderNav(key: Extract<KeyModel, { kind: "nav" }>, frame: Frame): string {
	const arrow = `<path d="M60 26 L36 46 L60 66 M38 46 H104" stroke="#e5e7eb" stroke-width="9" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
	if (key.icon === "back") return svg(rect("#111827") + arrow + text("back", 72, 118, 24, "#9ca3af", 700));
	const counts =
		key.waiting > 0
			? text(`${key.waiting} need you`, 72, 100, 20, frame.blinkOn ? "#ffb020" : "#ffe2a8", 800)
			: key.done > 0
				? text(`${key.done} done`, 72, 100, 20, "#3ddc84", 800)
				: text("all clear", 72, 100, 20, "#6b7280", 700);
	return svg(rect("#111827") + arrow + counts + text("exit", 72, 130, 18, "#6b7280", 700));
}

function renderPage(page: number, pages: number): string {
	return svg(
		rect("#111827") +
			`<path d="M48 30 L84 56 L48 82" stroke="#e5e7eb" stroke-width="10" fill="none" stroke-linecap="round" stroke-linejoin="round"/>` +
			text(`${page + 1} / ${pages}`, 72, 122, 24, "#9ca3af", 700),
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
			`<rect x="3" y="3" width="138" height="138" rx="14" fill="none" stroke="${tone.accent}" stroke-width="${key.selected ? 8 : 3}"/>` +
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
		rect("#0f141b") +
			`<path d="M72 4 l-8 8 h16 z" fill="#374151"/>` +
			lines.map((l, i) => text(l, 10, 30 + i * (size + 5), size, "#cbd5e1", 500, "start")).join(""),
	);
}

function renderScreen(): string {
	return svg(
		rect("#111827") +
			`<rect x="30" y="26" width="84" height="56" rx="6" fill="none" stroke="#e5e7eb" stroke-width="7"/>` +
			`<path d="M60 96 h24 M72 84 v12" stroke="#e5e7eb" stroke-width="7" stroke-linecap="round"/>` +
			text("screen", 72, 128, 22, "#9ca3af", 700),
	);
}

function renderSubmit(enabled: boolean, label: string): string {
	const tone = enabled ? TONES.allow : TONES.idle;
	return svg(
		rect(tone.bg) +
			`<path d="M44 66 l20 20 l38 -42" stroke="${enabled ? "#ecfdf3" : "#52606d"}" stroke-width="12" fill="none" stroke-linecap="round" stroke-linejoin="round"/>` +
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
	const cacheKey = `${key.id}|${key.text}|${key.heading}|${boxes}|${key.mono}`;
	let layout = bannerCache.get(cacheKey);
	if (!layout) {
		layout = flowText(key.text, boxes, !!key.heading, key.mono ? 22 : 30, key.mono ? 0.62 : 0.56);
		bannerCache.set(cacheKey, layout);
		if (bannerCache.size > 200) bannerCache.delete(bannerCache.keys().next().value!);
	}
	const lines = layout.boxes[key.slice] ?? [];
	const first = key.slice === 0 && !!key.heading;
	const y0 = (first ? HEADING_H : 12) + layout.size;
	return svg(
		rect(tone.bg) +
			`<rect width="${S}" height="8" fill="${tone.accent}"/>` +
			(first ? text(ellipsis(key.heading!, 13), 10, 34, 18, tone.accent, 700, "start") : "") +
			(key.corner && key.slice === key.slices - 1 ? text(key.corner, 134, 34, 18, tone.accent, 800, "end") : "") +
			lines.map((l, i) => text(l, 10, y0 + i * (layout!.size + 4), layout!.size, tone.fg, 600, "start", key.mono ? MONO : FONT)).join(""),
	);
}

const HEADING_H = 46;

/** Flow words through `boxes` key-sized boxes, picking the largest font size that fits everything. */
export function flowText(value: string, boxes: number, heading: boolean, maxSize = 30, charWidth = 0.56): { boxes: string[][]; size: number } {
	const words = value.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
	let result: { boxes: string[][]; size: number } | undefined;
	for (const size of [30, 26, 23, 20, 18, 16, 14].filter((x) => x <= maxSize)) {
		const perLine = Math.floor((S - 16) / (size * charWidth));
		const linesIn = (box: number) => Math.floor((S - (box === 0 && heading ? HEADING_H : 12) - 6) / (size + 4));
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

function rect(fill: string): string {
	return `<rect width="${S}" height="${S}" fill="${fill}"/>`;
}

function text(value: string, x: number, y: number, size: number, fill: string, weight: number, anchor: "middle" | "start" | "end" = "middle", family = FONT): string {
	return `<text x="${x}" y="${y}" font-family="${family}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${escapeXml(value)}</text>`;
}

function escapeXml(s: string): string {
	return s.replace(/[<>&"']/g, (ch) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[ch]!);
}

function svg(body: string): string {
	return svgView(body, 0, 0);
}

function svgView(body: string, x: number, y: number): string {
	const doc = `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="${x} ${y} ${S} ${S}">${body}</svg>`;
	return `data:image/svg+xml,${encodeURIComponent(doc)}`;
}

/** Inbox key (for the user's own profile): sessions needing you, at a glance. */
export function renderInbox(c: { waiting: number; done: number; working: number; total: number; briefs?: number }, frame: Frame): string {
	if (c.waiting > 0) {
		const on = frame.blinkOn;
		return svg(
			rect(on ? "#7a4b00" : "#3a2400") +
				`<rect width="${S}" height="10" fill="#ffb020"/>` +
				text(String(c.waiting), 72, 92, 64, "#fff4e0", 800) +
				text("need you", 72, 128, 22, "#ffb020", 800),
		);
	}
	if (c.briefs) {
		const on = frame.blinkOn;
		return svg(
			rect(on ? "#7c3aed" : VIOLET.bg) +
				`<rect width="${S}" height="10" fill="${VIOLET.accent}"/>` +
				docIcon(50, 22, "#ffffff", 3) +
				text(c.briefs === 1 ? "brief ready" : `${c.briefs} briefs`, 72, 120, 20, "#ffffff", 800),
		);
	}
	if (c.done > 0) {
		return svg(
			rect("#14532d") + `<rect width="${S}" height="10" fill="#3ddc84"/>` + text(String(c.done), 72, 92, 64, "#e3fcec", 800) + text("done", 72, 128, 22, "#3ddc84", 800),
		);
	}
	const sub = c.working > 0 ? `${c.working} working` : c.total > 0 ? `${c.total} idle` : "no sessions";
	return svg(
		rect("#111827") +
			`<path d="M44 70 l20 20 l38 -42" stroke="#3ddc84" stroke-width="12" fill="none" stroke-linecap="round" stroke-linejoin="round"/>` +
			text(sub, 72, 128, 20, "#9ca3af", 700),
	);
}
