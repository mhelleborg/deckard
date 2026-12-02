import type { Prompt, PromptQuestion, Session } from "./sessions.js";

/** Where the user is in the Deckard panel. */
export type Nav =
	| { view: "home"; page: number }
	| { view: "group"; project: string; page: number }
	| { view: "prompt"; sessionId: string; promptId: string; step: number; picks: string[][]; from: Exclude<Nav, { view: "prompt" }> };

export const HOME: Nav = { view: "home", page: 0 };

export type Tone = "idle" | "working" | "waiting" | "done" | "allow" | "deny" | "neutral" | "accent";

/** What a key shows. Rendering lives in render.ts. */
export type KeyModel =
	| { kind: "empty" }
	| { kind: "session"; session: Session; inGroup?: boolean }
	| { kind: "group"; project: string; sessions: Session[] }
	| { kind: "nav"; icon: "exit" | "back"; waiting: number; done: number }
	| { kind: "page"; page: number; pages: number }
	/** One slice of a text banner spread over several keys. */
	| { kind: "banner"; id: string; heading?: string; corner?: string; text: string; slice: number; slices: number; rows: number; tone: Tone; mono?: boolean }
	| { kind: "option"; label: string; sub?: string; index: number; tone: Tone; selected?: boolean; multi?: boolean }
	| { kind: "note"; text: string }
	| { kind: "screen" }
	| { kind: "submit"; enabled: boolean; label: string };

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
	| { type: "screen"; id: string };

export type Cell = { key: KeyModel; press?: Press };

export type Layout = { columns: number; rows: number };

const EMPTY: Cell = { key: { kind: "empty" } };

/** Lay out the current view over a device's keys (reading order). */
export function buildView(sessions: Session[], nav: Nav, layout: Layout): Cell[] {
	const size = layout.columns * layout.rows;
	switch (nav.view) {
		case "home":
			return homeView(sessions, nav.page, size);
		case "group":
			return groupView(sessions, nav.project, nav.page, size);
		case "prompt": {
			const session = sessions.find((s) => s.id === nav.sessionId);
			const prompt = session?.prompts.find((p) => p.id === nav.promptId);
			if (!session || !prompt) return buildView(sessions, nav.from, layout);
			return promptView(session, prompt, nav, layout);
		}
	}
}

/** True when a prompt view points at a prompt that no longer exists. */
export function isStale(sessions: Session[], nav: Nav): boolean {
	if (nav.view === "prompt") {
		const s = sessions.find((x) => x.id === nav.sessionId);
		return !s?.prompts.some((p) => p.id === nav.promptId);
	}
	if (nav.view === "group") return !sessions.some((s) => s.project === nav.project);
	return false;
}

function counts(sessions: Session[]) {
	return {
		waiting: sessions.filter((s) => s.status === "waiting").length,
		done: sessions.filter((s) => s.status === "done" && s.attention).length,
	};
}

function homeView(sessions: Session[], page: number, size: number): Cell[] {
	const nav: Cell = { key: { kind: "nav", icon: "exit", ...counts(sessions) }, press: { type: "exit" } };
	const capacity = size - 1;
	let items: Cell[] = sessions.map(sessionCell);

	if (items.length > capacity) {
		// Group by project; a project with one session keeps a direct session key.
		const projects = new Map<string, Session[]>();
		for (const s of sessions) projects.set(s.project, [...(projects.get(s.project) ?? []), s]);
		items = [...projects.entries()].map(([project, list]) =>
			list.length === 1 ? sessionCell(list[0]) : { key: { kind: "group", project, sessions: list }, press: { type: "group", project } },
		);
	}
	return paged(nav, items, page, size);
}

function groupView(sessions: Session[], project: string, page: number, size: number): Cell[] {
	const nav: Cell = { key: { kind: "nav", icon: "back", ...counts(sessions) }, press: { type: "back" } };
	const cells = sessions.filter((s) => s.project === project).map((s): Cell => ({ key: { kind: "session", session: s, inGroup: true }, press: { type: "session", id: s.id } }));
	return paged(nav, cells, page, size);
}

function sessionCell(session: Session): Cell {
	return { key: { kind: "session", session }, press: { type: "session", id: session.id } };
}

/** Fill keys after the nav key; when items overflow, the last key pages through them. */
function paged(nav: Cell, items: Cell[], page: number, size: number): Cell[] {
	const capacity = size - 1;
	let shown = items;
	let pager: Cell | undefined;
	if (items.length > capacity) {
		const per = capacity - 1;
		const pages = Math.ceil(items.length / per);
		const p = ((page % pages) + pages) % pages;
		shown = items.slice(p * per, p * per + per);
		pager = { key: { kind: "page", page: p, pages }, press: { type: "page", to: (p + 1) % pages } };
	}
	const cells = [nav, ...shown];
	while (cells.length < size - (pager ? 1 : 0)) cells.push(EMPTY);
	if (pager) cells.push(pager);
	return cells.slice(0, size);
}

function promptView(session: Session, prompt: Prompt, nav: Extract<Nav, { view: "prompt" }>, layout: Layout): Cell[] {
	const { columns, rows } = layout;
	const size = columns * rows;
	const cells: Cell[] = Array.from({ length: size }, () => EMPTY);
	const at = (row: number, col: number, cell: Cell) => {
		if (row < rows && col < columns) cells[row * columns + col] = cell;
	};
	const banner = (row: number, fromCol: number, toCol: number, id: string, text: string, tone: Tone, heading?: string, corner?: string, mono = false) => {
		const bannerRows = 1;
		const slices = toCol - fromCol + 1;
		for (let r = 0; r < bannerRows; r++) {
			for (let c = fromCol; c <= toCol; c++) {
				at(row + r, c, {
					key: { kind: "banner", id, heading, corner, text, slice: r * slices + (c - fromCol), slices, rows: bannerRows, tone, mono },
				});
			}
		}
	};

	at(0, 0, { key: { kind: "nav", icon: "back", waiting: 0, done: 0 }, press: { type: "back" } });
	at(0, 1, { key: { kind: "session", session }, press: { type: "screen", id: session.id } });
	const screen: Cell = { key: { kind: "screen" }, press: { type: "screen", id: session.id } };
	const last = columns - 1;

	if (prompt.kind === "permission") {
		const ask = `Allow ${prompt.title}?${prompt.summary ? ` ${prompt.summary}` : ""}`;
		banner(0, 2, last, `${prompt.id}:title`, ask, "waiting", session.worktree ?? session.project);
		at(1, 0, { key: { kind: "option", label: "Yes", index: 0, tone: "allow" }, press: { type: "permission", choice: "allow" } });
		if (prompt.always) {
			at(1, 1, { key: { kind: "option", label: "Always", sub: prompt.always.label, index: 0, tone: "allow" }, press: { type: "permission", choice: "always" } });
		}
		at(1, Math.min(3, last - 1), { key: { kind: "option", label: "No", index: 0, tone: "deny" }, press: { type: "permission", choice: "deny" } });
		at(1, last, screen);
		if (rows > 2) banner(2, 0, last, `${prompt.id}:detail`, prompt.detail || prompt.title, "neutral", undefined, undefined, true);
		return cells;
	}

	const step = Math.min(nav.step, prompt.questions.length - 1);
	const q: PromptQuestion = prompt.questions[step];
	const progress = prompt.questions.length > 1 ? `${step + 1}/${prompt.questions.length}` : undefined;
	banner(0, 2, last, `${prompt.id}:q${step}`, q.question, "waiting", q.header ?? "Question", progress);

	const picks = nav.picks[step] ?? [];
	const optionCols = Math.min(q.options.length, last); // leave the last column for "screen"
	q.options.slice(0, optionCols).forEach((o, i) => {
		const selected = picks.includes(o.label);
		at(1, i, {
			key: { kind: "option", label: o.label, index: i + 1, tone: selected ? "accent" : "neutral", selected, multi: q.multiSelect },
			press: { type: "pick", question: step, label: o.label },
		});
		if (rows > 2 && o.description && o.description !== o.label) at(2, i, { key: { kind: "note", text: o.description } });
	});
	at(1, last, screen);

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
