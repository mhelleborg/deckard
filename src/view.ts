import type { Brief } from "./brief.js";
import { isInside, type KnownProject } from "./catalog.js";
import type { PastSession } from "./history.js";
import { isFailed, isStalled, isStruggling, lastActivity, prettyTool, type Prompt, type PromptQuestion, type Session, type SessionStats, type Usage } from "./sessions.js";

/** Where the user is in the Deckard panel. */
export type Nav =
	| { view: "home"; page: number }
	| { view: "group"; project: string; page: number }
	/** Known project folders, to start a new session in (top level, from the key at the end of Home). */
	| { view: "projects"; page: number }
	/** Past sessions to resume, all or those of one project folder (`folder`: its path). Next to New session on Home. */
	| { view: "restore"; folder?: string; page: number }
	/** Pick the folder the restore view shows (`folder`: the current filter, to go back to). */
	| { view: "restoreFolders"; folder?: string; page: number }
	/** Session menu (long press on a session): focus, brief, answer. */
	| { view: "session"; sessionId: string; from: ListNav }
	/** Confirm ending a session (its menu's End key): stop Claude Code and close its terminal tab. */
	| { view: "end"; sessionId: string; from: SessionNav }
	| { view: "prompt"; sessionId: string; promptId: string; step: number; picks: string[][]; from: Exclude<Nav, { view: "prompt" }> };

/** The views that list sessions. */
export type ListNav = Extract<Nav, { view: "home" | "group" }>;
export type SessionNav = Extract<Nav, { view: "session" }>;

export const HOME: Nav = { view: "home", page: 0 };

export type Tone = "idle" | "working" | "waiting" | "done" | "stalled" | "failed" | "allow" | "deny" | "neutral" | "accent";

/** Plan usage as a key shows it: a few words, and how full the fullest window is (0..1). */
export type Gauge = { text: string; fraction: number };

/** What a key shows. Rendering lives in render.ts. */
export type KeyModel =
	| { kind: "empty" }
	| { kind: "session"; session: Session; inGroup?: boolean; hint?: "screen" }
	/** Home's entry to the projects view. */
	| { kind: "projects" }
	/** A known project folder: press to start a new session there. `live`: sessions running in it now. */
	| { kind: "project"; name: string; parent: string; live: number; pinned: boolean }
	/** Home's entry to the restore view. */
	| { kind: "restore" }
	/** A past session: press to resume it. `age`: minutes since it was last used. */
	| { kind: "past"; title: string; project: string; worktree?: string; age: number }
	/** The restore view's folder filter: the folder shown (undefined: all). Press to pick another. */
	| { kind: "filter"; folder?: string; count: number }
	/** A choice in the restore folder picker: a folder with past sessions, or all of them (no name). */
	| { kind: "restoreFolder"; name?: string; parent?: string; count: number; selected: boolean }
	/** The session menu's Diff key, with the lines the session changed when the status line reports them. */
	| { kind: "diff"; stats?: SessionStats }
	/** The session menu's Context key: how full the window is, how it got there, how long it will last. */
	| { kind: "context"; context: NonNullable<Session["context"]> }
	| { kind: "group"; project: string; sessions: Session[] }
	| { kind: "nav"; icon: "exit" | "back"; waiting: number; done: number; usage?: Gauge }
	| { kind: "page"; page: number; pages: number }
	/** One slice of a text banner spread over several keys. */
	| { kind: "banner"; id: string; heading?: string; corner?: string; text: string; slice: number; slices: number; rows: number; tone: Tone; mono?: boolean }
	| { kind: "option"; label: string; sub?: string; index: number; tone: Tone; selected?: boolean; multi?: boolean }
	| { kind: "note"; text: string }
	| { kind: "screen" }
	| { kind: "submit"; enabled: boolean; label: string }
	/** The session menu's End key (terminal sessions): asks to confirm, then stops the session and closes its tab. */
	| { kind: "end" }
	/** The Brief key: write or open a walkthrough of the session. Lights up when a new one is ready. */
	| { kind: "brief"; state: BriefKeyState; elapsed: number; age: number };

/**
 * none: never written · running: being written (a press opens the previous one, if any) · ready: new, unread ·
 * open: read, current · stale: read, the session has moved on since (a press still opens it; hold to update) · failed
 */
export type BriefKeyState = "none" | "running" | "ready" | "open" | "stale" | "failed";

export function briefState(b?: Brief): BriefKeyState {
	if (!b) return "none";
	if (b.status !== "ready") return b.status;
	if (!b.seen) return "ready";
	return b.stale ? "stale" : "open";
}

/** What pressing a key does. */
export type Press =
	| { type: "exit" }
	| { type: "back" }
	| { type: "page"; to: number }
	| { type: "session"; id: string }
	| { type: "group"; project: string }
	| { type: "permission"; choice: "allow" | "always" | "deny" }
	| { type: "pick"; question: number; label: string }
	| { type: "submit" }
	| { type: "screen"; id: string }
	| { type: "brief"; id: string }
	| { type: "diff"; id: string }
	| { type: "projects" }
	| { type: "launch"; path: string }
	| { type: "restore" }
	| { type: "resume"; id: string }
	| { type: "folders" }
	| { type: "filter"; folder?: string }
	| { type: "prompt"; id: string }
	/** The End key: open the confirmation. */
	| { type: "end"; id: string }
	/** The confirmation's End key: end the session now. */
	| { type: "confirmEnd"; id: string };

export type Cell = { key: KeyModel; press?: Press };

export type Layout = { columns: number; rows: number };

const EMPTY: Cell = { key: { kind: "empty" } };

/** Lay out the current view over a device's keys (reading order). */
export function buildView(sessions: Session[], nav: Nav, layout: Layout, now = Date.now(), projects: KnownProject[] = [], history: PastSession[] = [], usage?: Usage): Cell[] {
	const size = layout.columns * layout.rows;
	switch (nav.view) {
		case "home":
			return homeView(sessions, nav.page, size, usageGauge(usage, now));
		case "group":
			return groupView(sessions, nav.project, nav.page, size);
		case "projects":
			return projectsView(sessions, projects, nav.page, size);
		case "restore":
			return restoreView(sessions, resumable(sessions, history), projects, nav.folder, nav.page, size, now);
		case "restoreFolders":
			return restoreFoldersView(sessions, resumable(sessions, history), projects, nav.folder, nav.page, size);
		case "session": {
			const session = sessions.find((s) => s.id === nav.sessionId);
			if (!session) return buildView(sessions, nav.from, layout, now, projects, history, usage);
			return sessionView(session, layout, now);
		}
		case "end": {
			const session = sessions.find((s) => s.id === nav.sessionId);
			if (!session) return buildView(sessions, nav.from.from, layout, now, projects, history, usage);
			if (!canEnd(session)) return sessionView(session, layout, now);
			return endView(session, layout);
		}
		case "prompt": {
			const session = sessions.find((s) => s.id === nav.sessionId);
			const prompt = session?.prompts.find((p) => p.id === nav.promptId);
			if (!session || !prompt) return buildView(sessions, nav.from, layout, now, projects, history, usage);
			return promptView(session, prompt, nav, layout, now);
		}
	}
}

/** True when a prompt view points at a prompt that no longer exists. */
export function isStale(sessions: Session[], nav: Nav): boolean {
	if (nav.view === "prompt") {
		const s = sessions.find((x) => x.id === nav.sessionId);
		return !s?.prompts.some((p) => p.id === nav.promptId);
	}
	if (nav.view === "session" || nav.view === "end") return !sessions.some((s) => s.id === nav.sessionId);
	if (nav.view === "group") return !sessions.some((s) => s.project === nav.project);
	if (nav.view === "projects" || nav.view === "restore" || nav.view === "restoreFolders") return false;
	return false;
}

function counts(sessions: Session[]) {
	return {
		waiting: sessions.filter((s) => s.status === "waiting").length,
		done: sessions.filter((s) => s.status === "done" && s.attention).length,
	};
}

/** Home: exit, the sessions, and (last keys) the ways to resume a past session and to start a new one. */
function homeView(sessions: Session[], page: number, size: number, usage?: Gauge): Cell[] {
	const nav: Cell = { key: { kind: "nav", icon: "exit", ...counts(sessions), usage }, press: { type: "exit" } };
	const tail: Cell[] = [];
	if (size >= 6) tail.push({ key: { kind: "restore" }, press: { type: "restore" } });
	if (size >= 4) tail.push({ key: { kind: "projects" }, press: { type: "projects" } });
	const capacity = size - 1 - tail.length;
	let items: Cell[] = sessions.map(sessionCell);

	if (items.length > capacity) {
		// Group by project; a project with one session keeps a direct session key.
		const projects = new Map<string, Session[]>();
		for (const s of sessions) projects.set(s.project, [...(projects.get(s.project) ?? []), s]);
		items = [...projects.entries()].map(([project, list]) =>
			list.length === 1 ? sessionCell(list[0]) : { key: { kind: "group", project, sessions: list }, press: { type: "group", project } },
		);
	}
	return paged(nav, items, page, size, tail);
}

/** Known project folders, pinned first, then most recently used. Press one to start a session in it. */
function projectsView(sessions: Session[], projects: KnownProject[], page: number, size: number): Cell[] {
	const nav: Cell = { key: { kind: "nav", icon: "back", ...counts(sessions) }, press: { type: "back" } };
	const live = new Map<string, number>();
	for (const s of sessions) {
		const home = projectFor(s, projects);
		if (home) live.set(home.path, (live.get(home.path) ?? 0) + 1);
	}
	const cells = projects.map(
		(p): Cell => ({
			key: { kind: "project", name: p.name, parent: p.parent, pinned: p.pinned, live: live.get(p.path) ?? 0 },
			press: { type: "launch", path: p.path },
		}),
	);
	if (cells.length === 0) cells.push({ key: { kind: "note", text: "No projects yet. Folders you use Claude Code in show up here." } });
	return paged(nav, cells, page, size);
}

/** Past sessions that are not running now (a resumed session keeps its id), most recent first. */
function resumable(sessions: Session[], history: PastSession[]): PastSession[] {
	const live = new Set(sessions.map((s) => s.id));
	return history.filter((p) => !live.has(p.id));
}

/**
 * Restore: past sessions, most recent first, all or one project folder's. Key 1 is the folder filter.
 *   [ back ][ filter ][ past ][ past ][ past ]
 *   [ past ] …                       [ pager ]
 */
function restoreView(sessions: Session[], history: PastSession[], projects: KnownProject[], folder: string | undefined, page: number, size: number, now: number): Cell[] {
	const nav: Cell = { key: { kind: "nav", icon: "back", ...counts(sessions) }, press: { type: "back" } };
	const shown = folder ? history.filter((p) => projectFor(p, projects)?.path === folder) : history;
	const name = folder ? (projects.find((p) => p.path === folder)?.name ?? folder) : undefined;
	const filter: Cell = { key: { kind: "filter", folder: name, count: shown.length }, press: { type: "folders" } };
	const cells = shown.map(
		(p): Cell => ({
			key: { kind: "past", title: p.title, project: p.project, worktree: p.worktree, age: Math.max(0, Math.floor((now - p.lastUsed) / 60_000)) },
			press: { type: "resume", id: p.id },
		}),
	);
	if (cells.length === 0) cells.push({ key: { kind: "note", text: folder ? "No past sessions in this folder." : "No past sessions to resume." } });
	return paged([nav, filter], cells, page, size);
}

/** Pick what the restore view shows: all past sessions, or one project folder's (those with past sessions, most recent first). */
function restoreFoldersView(sessions: Session[], history: PastSession[], projects: KnownProject[], folder: string | undefined, page: number, size: number): Cell[] {
	const nav: Cell = { key: { kind: "nav", icon: "back", ...counts(sessions) }, press: { type: "back" } };
	const byFolder = new Map<string, { project: KnownProject; count: number }>();
	for (const p of history) {
		const home = projectFor(p, projects);
		if (!home) continue;
		const entry = byFolder.get(home.path) ?? { project: home, count: 0 };
		entry.count++;
		byFolder.set(home.path, entry);
	}
	const all: Cell = { key: { kind: "restoreFolder", count: history.length, selected: !folder }, press: { type: "filter" } };
	const cells = [...byFolder.values()].map(
		({ project, count }): Cell => ({
			key: { kind: "restoreFolder", name: project.name, parent: project.parent, count, selected: folder === project.path },
			press: { type: "filter", folder: project.path },
		}),
	);
	return paged(nav, [all, ...cells], page, size);
}

/** The project a session belongs to: the deepest known folder holding its cwd, else (worktrees) one with its repo name. */
export function projectFor(s: Pick<Session, "cwd" | "worktree" | "project">, projects: KnownProject[]): KnownProject | undefined {
	const holding = s.cwd ? projects.filter((p) => isInside(s.cwd!, p.path)).sort((a, b) => b.path.length - a.path.length)[0] : undefined;
	if (holding && !s.worktree) return holding;
	return projects.find((p) => p.name === s.project) ?? holding;
}

function groupView(sessions: Session[], project: string, page: number, size: number): Cell[] {
	const nav: Cell = { key: { kind: "nav", icon: "back", ...counts(sessions) }, press: { type: "back" } };
	const cells = sessions.filter((s) => s.project === project).map((s): Cell => ({ key: { kind: "session", session: s, inGroup: true }, press: { type: "session", id: s.id } }));
	return paged(nav, cells, page, size);
}

function sessionCell(session: Session): Cell {
	return { key: { kind: "session", session }, press: { type: "session", id: session.id } };
}

/** Fill keys after the head keys (nav first); when items overflow, a pager key (before the tail keys, if any) pages through them. */
function paged(head: Cell | Cell[], items: Cell[], page: number, size: number, tail: Cell[] = []): Cell[] {
	const heads = Array.isArray(head) ? head : [head];
	const capacity = size - heads.length - tail.length;
	let shown = items;
	let pager: Cell | undefined;
	if (items.length > capacity) {
		const per = capacity - 1;
		const pages = Math.ceil(items.length / per);
		const p = ((page % pages) + pages) % pages;
		shown = items.slice(p * per, p * per + per);
		pager = { key: { kind: "page", page: p, pages }, press: { type: "page", to: (p + 1) % pages } };
	}
	const cells = [...heads, ...shown];
	while (cells.length < size - (pager ? 1 : 0) - tail.length) cells.push(EMPTY);
	if (pager) cells.push(pager);
	cells.push(...tail);
	return cells.slice(0, size);
}

/** A blank grid with helpers to place keys and banners. */
function grid(layout: Layout) {
	const { columns, rows } = layout;
	const cells: Cell[] = Array.from({ length: columns * rows }, () => EMPTY);
	const at = (row: number, col: number, cell: Cell) => {
		if (row < rows && col < columns) cells[row * columns + col] = cell;
	};
	const banner = (row: number, fromCol: number, toCol: number, id: string, text: string, tone: Tone, heading?: string, corner?: string, mono = false) => {
		const slices = toCol - fromCol + 1;
		for (let c = fromCol; c <= toCol; c++) {
			at(row, c, { key: { kind: "banner", id, heading, corner, text, slice: c - fromCol, slices, rows: 1, tone, mono } });
		}
	};
	return { cells, at, banner, last: columns - 1 };
}

export function briefCell(session: Session, now: number): Cell {
	const b = session.brief;
	return {
		key: {
			kind: "brief",
			state: briefState(b),
			elapsed: b?.status === "running" ? Math.max(0, Math.floor((now - b.startedAt) / 1000)) : 0,
			age: b?.finishedAt ? Math.max(0, Math.floor((now - b.finishedAt) / 60_000)) : 0,
		},
		press: { type: "brief", id: session.id },
	};
}

/**
 * Whether the deck can end a session: one running in a terminal (or editor), whose process is Claude Code itself.
 * Desktop app sessions are the app's to close.
 */
export function canEnd(s: Session): boolean {
	return !!s.agentPid && !s.desktopId && s.agentName?.toLowerCase() === "claude";
}

/**
 * Session menu:
 *   [ back ][ session ][ ====== title banner ====== ][ end ]
 *   [ brief][  focus  ][ diff ][ answer ][ context ]
 *   [ ===== message / what it is doing / what you asked / folder ===== ]
 * End (top right, like a window's close button) only for sessions the deck can end.
 */
function sessionView(session: Session, layout: Layout, now: number): Cell[] {
	const { cells, at, banner, last } = grid(layout);
	const label = session.title ?? session.firstPrompt ?? session.worktree ?? session.project;
	const status = session.prompts[0]
		? session.prompts[0].kind === "question"
			? "question"
			: "permission"
		: session.status === "waiting"
			? "needs you"
			: isStalled(session, now)
				? `stalled ${duration(now - lastActivity(session))}`
				: isStruggling(session)
					? `${session.failures!.count} fails`
					: session.status === "working" && session.turnStartedAt
						? `working ${duration(now - session.turnStartedAt)}`
						: isFailed(session)
							? session.error!.label
							: session.status === "done" && session.outcome?.needsAction
								? "your call"
								: session.status;
	at(0, 0, { key: { kind: "nav", icon: "back", waiting: 0, done: 0 }, press: { type: "back" } });
	at(0, 1, { key: { kind: "session", session, hint: "screen" }, press: { type: "screen", id: session.id } });
	const end = canEnd(session);
	banner(0, 2, end ? last - 1 : last, `${session.id}:menu`, label, toneOf(session, now), session.worktree ? `${session.project} · ${session.worktree}` : session.project, status);
	if (end) at(0, last, { key: { kind: "end" }, press: { type: "end", id: session.id } });
	at(1, 0, briefCell(session, now));
	at(1, 1, { key: { kind: "screen" }, press: { type: "screen", id: session.id } });
	if (session.cwd) at(1, 2, { key: { kind: "diff", stats: session.stats }, press: { type: "diff", id: session.id } });
	if (session.prompts[0]) {
		at(1, 3, { key: { kind: "option", label: "Answer", index: 0, tone: "waiting" }, press: { type: "prompt", id: session.id } });
	}
	if (session.context && last >= 4) at(1, last, { key: { kind: "context", context: session.context } });
	if (layout.rows > 2) {
		// What the session is waiting on, else what it is doing, else how its turn ended, else what was asked of it,
		// else where it runs.
		const asked = session.firstPrompt && session.firstPrompt !== label ? session.firstPrompt : undefined;
		const where = session.cwd?.replace(/([\\/])/g, "$1 ");
		const doing = activityText(session);
		const ended = session.status === "working" || session.status === "waiting" ? undefined : resultText(session);
		const detail = session.message ?? doing ?? ended?.text ?? asked ?? where ?? "";
		const heading = session.message ? "Message" : doing ? "Now" : ended ? ended.heading : asked ? "You asked" : undefined;
		const plain = !session.message && !doing && !ended && !asked;
		if (detail) banner(2, 0, last, `${session.id}:detail:${heading}`, detail, ended?.heading === "Failed" ? "failed" : "neutral", heading, contextText(session), plain);
	}
	return cells;
}

/**
 * Confirm ending a session. The End that does it sits away from the menu's End key, so a double tap cannot end a
 * session by accident; Back and Cancel return to the menu.
 *   [ back ][ session ][ ===== End session? title ===== ]
 *   [ End  ][         ][        ][ cancel ]
 *   [ ===== what ending does ===== ]
 */
function endView(session: Session, layout: Layout): Cell[] {
	const { cells, at, banner, last } = grid(layout);
	const label = session.title ?? session.firstPrompt ?? session.worktree ?? session.project;
	at(0, 0, { key: { kind: "nav", icon: "back", waiting: 0, done: 0 }, press: { type: "back" } });
	at(0, 1, { key: { kind: "session", session, hint: "screen" }, press: { type: "screen", id: session.id } });
	banner(0, 2, last, `${session.id}:end`, label, "deny", "End session?", session.worktree ?? session.project);
	at(1, 0, { key: { kind: "option", label: "End", index: 0, tone: "deny" }, press: { type: "confirmEnd", id: session.id } });
	at(1, Math.min(3, last - 1), { key: { kind: "option", label: "Cancel", index: 0, tone: "neutral" }, press: { type: "back" } });
	if (layout.rows > 2) {
		const busy = session.prompts.length > 0 ? "Its open prompt goes unanswered. " : session.status === "working" ? "Its turn stops mid-way. " : "";
		const text = `${busy}Stops Claude Code and closes its tab (split tabs stay open). Restore session brings it back.`;
		banner(2, 0, last, `${session.id}:end:detail`, text, "neutral");
	}
	return cells;
}

/** How a session's last turn ended: an API error, or its outcome (with any background work still running). */
export function resultText(s: Session): { heading: string; text: string } | undefined {
	if (s.error) return { heading: "Failed", text: s.error.text ? `${s.error.label}: ${s.error.text}` : s.error.label };
	const o = s.outcome;
	const bg = s.background
		? `${s.background.count} background task${s.background.count === 1 ? "" : "s"} still running${
				s.background.tasks.some((t) => t.description) ? ` (${s.background.tasks.map((t) => t.description).filter(Boolean).join("; ")})` : ""
			}.`
		: "";
	if (!o) return bg ? { heading: "Background", text: bg } : undefined;
	// A desktop summary is the short line; the closing message says more.
	const body = o.detail ?? o.summary;
	const text = [o.needsAction ? `Needs you: ${o.needsAction}.` : "", o.source === "desktop" && o.detail ? `${o.summary}.` : "", body, bg].filter(Boolean).join(" ");
	return { heading: o.needsAction ? "Your call" : "Result", text };
}

/** What a session is busy with: compaction, the current tool, running subagents, failing calls, refused calls. */
export function activityText(s: Session): string | undefined {
	const parts: string[] = [];
	if (s.compactingSince) parts.push("Compacting the conversation");
	else if (s.status === "working" && s.tool) parts.push(`${prettyTool(s.tool.name)}${s.tool.summary ? `: ${s.tool.summary}` : ""}`);
	if (s.status === "working" && s.failures && s.failures.count >= 2) {
		parts.push(`${s.failures.count} failed in a row: ${prettyTool(s.failures.tool)}${s.failures.error ? ` (${s.failures.error})` : ""}`);
	}
	if (s.status === "working" && s.denied) {
		const what = `${prettyTool(s.denied.tool)}${s.denied.summary ? `: ${s.denied.summary}` : ""}`;
		// The reason comes as "[Irreversible Local Destruction]": brackets off, so its words can wrap on the keys.
		const reason = s.denied.reason?.replace(/^\s*\[|\]\s*$/g, "").trim();
		parts.push(`Auto mode blocked ${s.denied.count === 1 ? what : `${s.denied.count} calls, last ${what}`}${reason ? ` — ${reason}` : ""}`);
	}
	const agents = s.subagents ?? [];
	if (agents.length) {
		const types = new Map<string, number>();
		for (const a of agents) types.set(a.type ?? "agent", (types.get(a.type ?? "agent") ?? 0) + 1);
		const list = [...types].map(([t, n]) => (n > 1 ? `${t} ×${n}` : t)).join(", ");
		parts.push(`${agents.length} subagent${agents.length === 1 ? "" : "s"}: ${list}`);
	}
	return parts.length ? parts.join(" · ") : undefined;
}

/** "62% context" */
export function contextText(s: Session): string | undefined {
	if (!s.context) return undefined;
	return `${Math.round((100 * s.context.tokens) / s.context.limit)}% ctx`;
}

/** 950, 42k, 1.2M */
export function formatTokens(n: number): string {
	if (n < 1000) return String(Math.round(n));
	if (n < 999_500) return `${Math.round(n / 1000)}k`;
	const m = n / 1_000_000;
	return `${m >= 10 || Number.isInteger(Math.round(m * 10) / 10) ? Math.round(m) : m.toFixed(1)}M`;
}

/**
 * Roughly how many more turns fit: room left before the session's last auto-compaction size (where it will likely
 * compact again) or, without one, before the window is full, at the recent growth per turn.
 */
export function turnsLeft(c: NonNullable<Session["context"]>): { turns: number; until: "compact" | "full" } | undefined {
	if (!c.perTurn || c.perTurn <= 0) return undefined;
	const until = c.compactAt && c.compactAt > c.tokens ? "compact" : "full";
	const room = (until === "compact" ? c.compactAt! : c.limit) - c.tokens;
	return { turns: Math.max(0, Math.floor(room / c.perTurn)), until };
}

/** Short elapsed time for a key: 42s, 7m, 1h05. */
export function duration(ms: number): string {
	const sec = Math.max(0, Math.floor(ms / 1000));
	if (sec < 60) return `${sec}s`;
	const min = Math.floor(sec / 60);
	if (min < 60) return `${min}m`;
	return `${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}`;
}

/**
 * Plan usage for a key: the 5-hour window (with time to reset once it is 70% used) and the weekly one. Windows that
 * have reset since they were reported are left out, and so is anything over 12 hours old.
 */
export function usageGauge(u: Usage | undefined, now: number): Gauge | undefined {
	if (!u || now - u.at > 12 * 3_600_000) return undefined;
	const live = (w?: { pct: number; resetsAt?: number }) => (w && !(w.resetsAt && w.resetsAt <= now) ? w : undefined);
	const five = live(u.fiveHour);
	const week = live(u.sevenDay);
	if (!five && !week) return undefined;
	const parts: string[] = [];
	if (five) parts.push(`5h ${Math.round(five.pct)}%`);
	if (five && five.pct >= 70 && five.resetsAt) parts.push(duration(five.resetsAt - now));
	else if (week) parts.push(`7d ${Math.round(week.pct)}%`);
	return { text: parts.join(" \u00b7 "), fraction: Math.max(five?.pct ?? 0, week?.pct ?? 0) / 100 };
}

export function toneOf(s: Session, now = Date.now()): Tone {
	if (isFailed(s)) return "failed";
	if (isStalled(s, now) || isStruggling(s)) return "stalled";
	return s.status === "waiting" ? "waiting" : s.status === "working" ? "working" : s.status === "done" ? "done" : "idle";
}

/**
 * Prompt view: the session key (top left, next to back) brings its window up; the Brief key sits where the
 * screen key used to, at the end of the answer row.
 */
function promptView(session: Session, prompt: Prompt, nav: Extract<Nav, { view: "prompt" }>, layout: Layout, now: number): Cell[] {
	const { rows } = layout;
	const { cells, at, banner, last } = grid(layout);

	at(0, 0, { key: { kind: "nav", icon: "back", waiting: 0, done: 0 }, press: { type: "back" } });
	at(0, 1, { key: { kind: "session", session, hint: "screen" }, press: { type: "screen", id: session.id } });
	const brief = briefCell(session, now);

	if (prompt.kind === "permission") {
		const ask = `Allow ${prompt.title}?${prompt.summary ? ` ${prompt.summary}` : ""}`;
		banner(0, 2, last, `${prompt.id}:title`, ask, "waiting", session.worktree ?? session.project);
		at(1, 0, { key: { kind: "option", label: "Yes", index: 0, tone: "allow" }, press: { type: "permission", choice: "allow" } });
		if (prompt.always) {
			at(1, 1, { key: { kind: "option", label: "Always", sub: prompt.always.label, index: 0, tone: "allow" }, press: { type: "permission", choice: "always" } });
		}
		at(1, Math.min(3, last - 1), { key: { kind: "option", label: "No", index: 0, tone: "deny" }, press: { type: "permission", choice: "deny" } });
		at(1, last, brief);
		if (rows > 2) banner(2, 0, last, `${prompt.id}:detail`, prompt.detail || prompt.title, "neutral", undefined, undefined, true);
		return cells;
	}

	const step = Math.min(nav.step, prompt.questions.length - 1);
	const q: PromptQuestion = prompt.questions[step];
	const progress = prompt.questions.length > 1 ? `${step + 1}/${prompt.questions.length}` : undefined;
	banner(0, 2, last, `${prompt.id}:q${step}`, q.question, "waiting", q.header ?? "Question", progress);

	const picks = nav.picks[step] ?? [];
	const optionCols = Math.min(q.options.length, last); // leave the last column for the Brief key
	q.options.slice(0, optionCols).forEach((o, i) => {
		const selected = picks.includes(o.label);
		at(1, i, {
			key: { kind: "option", label: o.label, index: i + 1, tone: selected ? "accent" : "neutral", selected, multi: q.multiSelect },
			press: { type: "pick", question: step, label: o.label },
		});
		if (rows > 2 && o.description && o.description !== o.label) at(2, i, { key: { kind: "note", text: o.description } });
	});
	at(1, last, brief);

	if (rows > 2 && q.multiSelect) {
		const more = step < prompt.questions.length - 1;
		at(2, last, { key: { kind: "submit", enabled: picks.length > 0, label: more ? "Next" : "Send" }, press: { type: "submit" } });
	}
	return cells;
}

/** Build the AskUserQuestion answers map ("question" -> "label" or "a, b"). */
export function answersFor(prompt: Prompt, picks: string[][]): Record<string, string> {
	const answers: Record<string, string> = {};
	prompt.questions.forEach((q, i) => {
		if (picks[i]?.length) answers[q.question] = picks[i].join(", ");
	});
	return answers;
}

/** The session/prompt a fresh look at the deck should open: the only open prompt, if there is exactly one. */
export function soleOpenPrompt(sessions: Session[]): { session: Session; prompt: Prompt } | undefined {
	const open = sessions.flatMap((session) => session.prompts.map((prompt) => ({ session, prompt })));
	return open.length === 1 ? open[0] : undefined;
}
