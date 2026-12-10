import assert from "node:assert/strict";
import { test } from "node:test";
import { DeckController, type DeckHost } from "../src/deck.js";
import { renderKey } from "../src/render.js";
import { SessionStore } from "../src/sessions.js";
import type { KnownProject } from "../src/catalog.js";
import type { PastSession } from "../src/history.js";
import { projectOf } from "../src/project.js";
import { buildView, HOME } from "../src/view.js";

const layout = { columns: 5, rows: 3 };
const start = (s: SessionStore, id: string, cwd = `X:/git/${id}`) => s.apply({ session_id: id, hook_event_name: "SessionStart", cwd });

const project = (name: string, extra: Partial<KnownProject> = {}): KnownProject => ({ path: `X:/git/${name}`, name, parent: "X:/git", lastUsed: 0, pinned: false, ...extra });

const past = (id: string, cwd: string, title: string, lastUsed: number): PastSession => ({ id, cwd, ...projectOf(cwd), title, lastUsed });

function host(store: SessionStore, projects: KnownProject[] = [], history: PastSession[] = []) {
	const calls: string[] = [];
	const h: DeckHost = {
		store,
		log: () => {},
		focus: async (s) => (calls.push(`focus:${s.id}`), true),
		switchProfile: async (d, p) => void calls.push(`switch:${p ?? "previous"}`),
		brief: async (s, force) => {
			calls.push(`brief:${s.id}${force ? ":force" : ""}`);
			return "started";
		},
		diff: async (s) => (calls.push(`diff:${s.id}`), true),
		projects: () => projects,
		refreshProjects: () => void calls.push("refresh"),
		launch: async (p) => (calls.push(`launch:${p.name}`), true),
		history: () => history,
		refreshHistory: () => void calls.push("refreshHistory"),
		resume: async (p) => (calls.push(`resume:${p.id}`), true),
		end: async (s) => (calls.push(`end:${s.id}`), store.remove(s.id), true),
	};
	return { h, calls };
}

function deck(store: SessionStore, projects: KnownProject[] = [], history: PastSession[] = []) {
	const { h, calls } = host(store, projects, history);
	const d = new DeckController("dev", layout, h);
	for (let i = 0; i < 15; i++) d.attach(i, `k${i}`, { setImage() {} });
	d.render({ blinkOn: true, tick: 0 });
	return { d, calls, rerender: () => d.render({ blinkOn: true, tick: 0 }) };
}

test("home: exit key then sessions in stable order, empty keys after", () => {
	const s = new SessionStore();
	["a", "b", "c"].forEach((id) => start(s, id));
	const cells = buildView(s.list(), HOME, layout);
	assert.equal(cells.length, 15);
	assert.equal(cells[0].key.kind, "nav");
	assert.deepEqual(cells.slice(1, 4).map((c) => c.key.kind === "session" && c.key.session.id), ["a", "b", "c"]);
	assert.equal(cells[4].key.kind, "empty");
});

test("home: overflow groups by project, single-session projects stay direct", () => {
	const s = new SessionStore();
	for (let i = 0; i < 12; i++) start(s, `big${i}`, `X:/git/big/.claude/worktrees/w${i}`);
	for (let i = 0; i < 4; i++) start(s, `solo${i}`);
	const cells = buildView(s.list(), HOME, layout);
	const kinds = cells.map((c) => c.key.kind);
	assert.equal(kinds[1], "group");
	assert.equal(cells[1].key.kind === "group" && cells[1].key.sessions.length, 12);
	assert.deepEqual(kinds.slice(2, 6), ["session", "session", "session", "session"]);
});

test("home: pages when even groups overflow", () => {
	const s = new SessionStore();
	for (let i = 0; i < 20; i++) start(s, `p${i}`);
	const cells = buildView(s.list(), HOME, layout);
	assert.equal(cells[12].key.kind, "page");
	assert.equal(cells[13].key.kind, "restore");
	assert.equal(cells[14].key.kind, "projects");
	const page2 = buildView(s.list(), { view: "home", page: 1 }, layout);
	assert.equal(page2[1].key.kind === "session" && page2[1].key.session.id, "p11");
});

test("group view: back + project sessions", async () => {
	const s = new SessionStore();
	for (let i = 0; i < 15; i++) start(s, `w${i}`, `X:/git/big/.claude/worktrees/w${i}`);
	const { d, rerender } = deck(s);
	assert.equal(d.cells()[1].key.kind, "group");
	await d.press(1, false);
	rerender();
	assert.equal(d.nav.view, "group");
	assert.equal(d.cells()[0].key.kind === "nav" && d.cells()[0].key.icon, "back");
	await d.press(0, false);
	assert.equal(d.nav.view, "home");
});

test("session press: focus + acknowledge; with a prompt: open it; long press: session menu", async () => {
	const s = new SessionStore();
	start(s, "a");
	s.apply({ session_id: "a", hook_event_name: "Stop" });
	const { d, calls, rerender } = deck(s);
	await d.press(1, false);
	assert.deepEqual(calls, ["focus:a"]);
	assert.equal(s.get("a")!.attention, false);

	s.addPrompt({ session_id: "a", hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "ls" } });
	rerender();
	await d.press(1, false);
	assert.equal(d.nav.view, "prompt");
	d.nav = HOME;
	rerender();
	await d.press(1, true);
	assert.equal(d.nav.view, "session");
	rerender();
	const cells = d.cells();
	assert.equal(cells[5].key.kind, "brief");
	assert.equal(cells[6].key.kind, "screen");
	assert.equal(cells[7].key.kind, "diff");
	assert.equal(cells[8].key.kind === "option" && cells[8].key.label, "Answer");
	await d.press(6, false);
	await d.press(7, false);
	assert.deepEqual(calls, ["focus:a", "focus:a", "diff:a"]);
	await d.press(8, false);
	assert.equal(d.nav.view, "prompt");
	await d.press(0, false); // back to the menu
	assert.equal(d.nav.view, "session");
	await d.press(0, false); // back home
	assert.equal(d.nav.view, "home");
});

test("brief key: press opens or writes, long press always writes; lit when a new one is ready", async () => {
	const s = new SessionStore();
	start(s, "a");
	const { d, calls, rerender } = deck(s);
	await d.press(1, true); // menu
	rerender();
	assert.equal(d.cells()[5].key.kind === "brief" && d.cells()[5].key.state, "none");
	await d.press(5, false);
	await d.press(5, true);
	assert.deepEqual(calls, ["brief:a", "brief:a:force"]);

	s.setBrief("a", { status: "running", startedAt: Date.now() - 65_000, seen: false });
	rerender();
	const running = d.cells()[5].key;
	assert.equal(running.kind === "brief" && running.state, "running");
	assert.equal(running.kind === "brief" && running.elapsed >= 65, true);

	s.setBrief("a", { status: "ready", startedAt: 1, finishedAt: Date.now(), file: "x.html", seen: false });
	rerender();
	assert.equal(d.cells()[5].key.kind === "brief" && d.cells()[5].key.state, "ready");
	assert.equal(s.counts().briefs, 1);
});

test("home: a session with a new brief opens it on press", async () => {
	const s = new SessionStore();
	start(s, "a");
	s.setBrief("a", { status: "ready", startedAt: 1, finishedAt: 2, file: "x.html", seen: false });
	const { d, calls } = deck(s);
	await d.press(1, false);
	assert.deepEqual(calls, ["brief:a"]);
});

test("prompt view: brief key at the end of the answer row, session key shows the window", async () => {
	const s = new SessionStore();
	const { prompt } = s.addPrompt({ session_id: "a", hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "ls" } });
	const { d, calls, rerender } = deck(s);
	d.openPrompt(s.get("a")!, prompt.id);
	rerender();
	assert.equal(d.cells()[9].key.kind, "brief");
	await d.press(9, false);
	await d.press(1, false);
	assert.deepEqual(calls, ["brief:a", "focus:a"]);
	assert.equal(d.nav.view, "prompt");
});

test("permission: Yes / Always / No keys produce hook decisions", async () => {
	for (const [index, expected] of [
		[5, { behavior: "allow" }],
		[6, { behavior: "allow", updatedPermissions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "npm test" }] }] }],
		[8, { behavior: "deny", message: "Denied from Stream Deck" }],
	] as const) {
		const s = new SessionStore();
		const { prompt, decision } = s.addPrompt({
			session_id: "a",
			hook_event_name: "PermissionRequest",
			tool_name: "Bash",
			tool_input: { command: "npm test" },
			permission_suggestions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "npm test" }] }, { type: "setMode", mode: "acceptEdits" }],
		});
		const { d, rerender } = deck(s);
		d.openPrompt(s.get("a")!, prompt.id);
		rerender();
		const cells = d.cells();
		assert.equal(cells[2].key.kind, "banner");
		assert.equal(cells[10].key.kind === "banner" && cells[10].key.text, "npm test");
		assert.equal(cells[6].key.kind === "option" && cells[6].key.sub, "npm test");
		await d.press(index, false);
		assert.deepEqual(await decision, expected);
		assert.equal(d.nav.view, "home");
	}
});

test("permission with only a mode-switch suggestion has no Always key", () => {
	const s = new SessionStore();
	const { prompt } = s.addPrompt({ session_id: "a", hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "x" }, permission_suggestions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }] });
	const cells = buildView(s.list(), { view: "prompt", sessionId: "a", promptId: prompt.id, step: 0, picks: [], from: HOME }, layout);
	assert.equal(cells[6].key.kind, "empty");
});

test("questions: single select answers and steps through; multi select toggles then sends", async () => {
	const s = new SessionStore();
	const tool_input = {
		questions: [
			{ question: "Color?", header: "Color", multiSelect: false, options: [{ label: "Red", description: "warm" }, { label: "Blue" }] },
			{ question: "Toppings?", header: "Food", multiSelect: true, options: [{ label: "Cheese" }, { label: "Ham" }, { label: "Olives" }] },
		],
	};
	const { prompt, decision } = s.addPrompt({ session_id: "a", hook_event_name: "PermissionRequest", tool_name: "AskUserQuestion", tool_input });
	const { d, rerender } = deck(s);
	d.openPrompt(s.get("a")!, prompt.id);
	rerender();
	let cells = d.cells();
	assert.equal(cells[5].key.kind === "option" && cells[5].key.label, "Red");
	assert.equal(cells[10].key.kind === "note" && cells[10].key.text, "warm");
	assert.equal(cells[9].key.kind, "brief");

	await d.press(6, false); // Blue -> next question
	rerender();
	cells = d.cells();
	assert.equal(cells[2].key.kind === "banner" && cells[2].key.heading, "Food");
	assert.equal(cells[4].key.kind === "banner" && cells[4].key.corner, "2/2");
	assert.equal(cells[14].key.kind === "submit" && cells[14].key.enabled, false);

	await d.press(5, false); // Cheese
	await d.press(7, false); // Olives
	await d.press(5, false); // un-Cheese
	await d.press(5, false); // Cheese again
	rerender();
	assert.equal(d.cells()[14].key.kind === "submit" && d.cells()[14].key.enabled, true);
	await d.press(14, false);

	const result = await decision;
	assert.deepEqual(result?.updatedInput?.answers, { "Color?": "Blue", "Toppings?": "Olives, Cheese" });
	assert.equal(result?.behavior, "allow");
});

test("prompt view closes by itself when the prompt is resolved elsewhere", () => {
	const s = new SessionStore();
	const { prompt } = s.addPrompt({ session_id: "a", hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "x" } });
	const { d, rerender } = deck(s);
	d.openPrompt(s.get("a")!, prompt.id);
	s.cancelPrompt(prompt.id);
	rerender();
	assert.equal(d.nav.view, "home");
});

test("exit switches back to the previous profile", async () => {
	const s = new SessionStore();
	const { d, calls } = deck(s);
	await d.press(0, false);
	assert.deepEqual(calls, ["switch:previous"]);
});

test("every key model renders to an SVG data URL", () => {
	const s = new SessionStore();
	start(s, "a");
	const { prompt } = s.addPrompt({
		session_id: "a",
		hook_event_name: "PermissionRequest",
		tool_name: "AskUserQuestion",
		tool_input: { questions: [{ question: "A very long question that will need to wrap across the banner?", multiSelect: true, options: [{ label: "One" }, { label: "Two" }] }] },
	});
	const cells = buildView(s.list(), { view: "prompt", sessionId: "a", promptId: prompt.id, step: 0, picks: [], from: HOME }, layout);
	for (const c of cells) assert.match(renderKey(c.key, { blinkOn: false, tick: 1 }), /^data:image\/svg\+xml,/);
});

test("home: the last key opens the projects view; a project press starts a session and returns home", async () => {
	const s = new SessionStore();
	start(s, "a", "X:/git/deckard/.claude/worktrees/w1");
	const projects = [project("deckard", { pinned: true }), project("cards")];
	const { d, calls, rerender } = deck(s, projects);
	assert.equal(d.cells()[14].key.kind, "projects");
	await d.press(14, false);
	rerender();
	assert.equal(d.nav.view, "projects");
	const cells = d.cells();
	assert.equal(cells[0].key.kind === "nav" && cells[0].key.icon, "back");
	assert.deepEqual(
		cells.slice(1, 3).map((c) => c.key.kind === "project" && [c.key.name, c.key.live, c.key.pinned]),
		[
			["deckard", 1, true],
			["cards", 0, false],
		],
	);
	await d.press(2, false);
	assert.deepEqual(calls, ["refresh", "launch:cards"]);
	assert.equal(d.nav.view, "home");

	// A quick second press does not start a second session.
	d.nav = { view: "projects", page: 0 };
	rerender();
	assert.equal(await d.press(2, false), false);
	assert.deepEqual(calls, ["refresh", "launch:cards"]);
	await d.press(0, false);
	assert.equal(d.nav.view, "home");
});

test("projects view: a note when there are none, and pages when there are many", () => {
	const s = new SessionStore();
	const none = buildView(s.list(), { view: "projects", page: 0 }, layout);
	assert.equal(none[1].key.kind, "note");
	const many = Array.from({ length: 20 }, (_, i) => project(`p${i}`));
	const cells = buildView(s.list(), { view: "projects", page: 0 }, layout, Date.now(), many);
	assert.equal(cells[14].key.kind, "page");
	assert.equal(cells[13].key.kind === "project" && cells[13].key.name, "p12");
});

test("restore: next to New session; lists past sessions that are not running, filters by folder, resumes", async () => {
	const s = new SessionStore();
	const now = Date.now();
	const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
	start(s, ids[0], "X:/git/deckard");
	const history = [
		past(ids[0], "X:/git/deckard", "running now", now),
		past(ids[1], "X:/git/deckard/.claude/worktrees/w1", "Fix the hook", now - 3 * 3_600_000),
		past(ids[2], "X:/git/cards", "Card layout", now - 2 * 86_400_000),
	];
	const projects = [project("deckard"), project("cards")];
	const { d, calls, rerender } = deck(s, projects, history);
	assert.equal(d.cells()[13].key.kind, "restore");
	await d.press(13, false);
	rerender();
	assert.deepEqual(d.nav, { view: "restore", page: 0 });
	let cells = d.cells();
	assert.deepEqual(cells[1].key, { kind: "filter", folder: undefined, count: 2 });
	assert.deepEqual(
		cells.slice(2, 4).map((c) => c.key.kind === "past" && [c.key.title, c.key.project, c.key.worktree]),
		[
			["Fix the hook", "deckard", "w1"],
			["Card layout", "cards", undefined],
		],
	);
	assert.equal(cells[4].key.kind, "empty");

	// The filter key opens the folder picker: all, then folders with past sessions (the worktree counts for its repo).
	await d.press(1, false);
	rerender();
	cells = d.cells();
	assert.deepEqual(
		cells.slice(1, 4).map((c) => c.key.kind === "restoreFolder" && [c.key.name, c.key.count, c.key.selected]),
		[
			[undefined, 2, true],
			["deckard", 1, false],
			["cards", 1, false],
		],
	);
	await d.press(3, false);
	rerender();
	assert.deepEqual(d.nav, { view: "restore", folder: "X:/git/cards", page: 0 });
	cells = d.cells();
	assert.equal(cells[1].key.kind === "filter" && cells[1].key.folder, "cards");
	assert.equal(cells[2].key.kind === "past" && cells[2].key.title, "Card layout");
	assert.equal(cells[3].key.kind, "empty");

	// Back from the picker returns to the filtered list; resuming goes home, and a double tap resumes once.
	await d.press(1, false);
	rerender();
	await d.press(0, false);
	assert.deepEqual(d.nav, { view: "restore", folder: "X:/git/cards", page: 0 });
	rerender();
	await d.press(2, false);
	assert.equal(d.nav.view, "home");
	d.nav = { view: "restore", folder: "X:/git/cards", page: 0 };
	rerender();
	assert.equal(await d.press(2, false), false);
	assert.deepEqual(calls, ["refreshHistory", "refresh", `resume:${ids[2]}`]);

	// Long press on a folder in the New session view: that folder's past sessions.
	d.nav = { view: "projects", page: 0 };
	rerender();
	await d.press(1, true);
	assert.deepEqual(d.nav, { view: "restore", folder: "X:/git/deckard", page: 0 });
	for (const c of d.cells()) assert.match(renderKey(c.key, { blinkOn: true, tick: 0 }), /^data:image\/svg\+xml,/);
});

test("restore: the filter key stays put while paging; a note when there is nothing", () => {
	const s = new SessionStore();
	const empty = buildView(s.list(), { view: "restore", page: 0 }, layout);
	assert.equal(empty[2].key.kind, "note");
	const many = Array.from({ length: 20 }, (_, i) => past(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, "X:/git/a", `t${i}`, 0));
	const p2 = buildView(s.list(), { view: "restore", page: 1 }, layout, Date.now(), [], many);
	assert.equal(p2[1].key.kind, "filter");
	assert.equal(p2[2].key.kind === "past" && p2[2].key.title, "t12");
	assert.equal(p2[14].key.kind, "page");
});

test("session menu: what the session is doing, and its context use", () => {
	const s = new SessionStore();
	start(s, "a");
	s.apply({ session_id: "a", hook_event_name: "UserPromptSubmit", prompt: "fix it" });
	s.apply({ session_id: "a", hook_event_name: "PreToolUse", tool_name: "Bash", tool_summary: "Run the tests" });
	s.apply({ session_id: "a", hook_event_name: "SubagentStart", agent_id: "x1", agent_type: "Explore" });
	s.apply({ session_id: "a", hook_event_name: "SubagentStart", agent_id: "x2", agent_type: "Explore" });
	s.setTranscriptInfo("a", { context: { tokens: 620_000, limit: 1_000_000 } });
	const cells = buildView(s.list(), { view: "session", sessionId: "a", from: HOME }, layout);
	const detail = cells[10].key;
	assert.equal(detail.kind === "banner" && detail.heading, "Now");
	assert.equal(detail.kind === "banner" && detail.text, "Bash: Run the tests · 2 subagents: Explore ×2");
	assert.equal(cells[14].key.kind === "banner" && cells[14].key.corner, "62% ctx");
	assert.equal(cells[4].key.kind === "banner" && cells[4].key.corner, "working 0s");
});

test("render: session status line shows the tool and turn time, stalled, compacting", async () => {
	const { sessionStatus } = await import("../src/render.js");
	const { STALL_MS } = await import("../src/sessions.js");
	const s = new SessionStore();
	start(s, "a");
	s.apply({ session_id: "a", hook_event_name: "UserPromptSubmit", prompt: "go" });
	s.apply({ session_id: "a", hook_event_name: "PreToolUse", tool_name: "Bash" });
	const a = s.get("a")!;
	const t0 = a.turnStartedAt!;
	assert.equal(sessionStatus(a, t0 + 125_000), "Bash 2m");
	s.apply({ session_id: "a", hook_event_name: "PostToolUse", tool_name: "Bash" });
	assert.equal(sessionStatus(a, a.updatedAt + 5_000), `working ${Math.floor((a.updatedAt + 5_000 - t0) / 1000)}s`);
	assert.equal(sessionStatus(a, a.updatedAt + STALL_MS + 60_000).startsWith("stalled "), true);
	s.apply({ session_id: "a", hook_event_name: "PreCompact", trigger: "auto" });
	assert.equal(sessionStatus(a, a.updatedAt + STALL_MS + 60_000), "compacting");
	s.apply({ session_id: "a", hook_event_name: "Stop" });
	assert.match(sessionStatus(a, Date.now()), /^done \d+s$/);
	for (const k of [{ kind: "projects" as const }, { kind: "diff" as const }, { kind: "project" as const, name: "deckard", parent: "X:\git", live: 2, pinned: true }]) {
		assert.match(renderKey(k, { blinkOn: true, tick: 0 }), /^data:image\/svg\+xml,/);
	}
});

test("session menu: End only for terminal sessions; it asks first, then ends and goes back to the list", async () => {
	const s = new SessionStore();
	start(s, "a");
	start(s, "b");
	s.update("b", { agentPid: 42, agentName: "claude" });
	const menu = (id: string) => buildView(s.list(), { view: "session", sessionId: id, from: HOME }, layout);
	// No process to end: the title banner keeps the whole row.
	assert.equal(menu("a")[4].key.kind, "banner");
	assert.equal(menu("b")[4].key.kind, "end");
	assert.equal(menu("b")[3].key.kind, "banner");
	// Desktop app sessions, and a process that is not Claude Code itself (node, a terminal), cannot be ended here.
	s.update("b", { desktopId: "local_1" });
	assert.equal(menu("b")[4].key.kind, "banner");
	s.update("a", { agentPid: 7, agentName: "node" });
	assert.equal(menu("a")[4].key.kind, "banner");

	s.update("a", { agentName: "claude" });
	const { d, calls, rerender } = deck(s);
	await d.press(1, true);
	rerender();
	await d.press(4, false);
	assert.equal(d.nav.view, "end");
	rerender();
	const cells = d.cells();
	assert.equal(cells[4].key.kind, "banner"); // nothing to press where End was
	assert.equal(cells[5].key.kind === "option" && cells[5].key.label, "End");
	assert.equal(cells[8].key.kind === "option" && cells[8].key.label, "Cancel");
	assert.equal(cells[10].key.kind === "banner" && cells[10].key.text.startsWith("Stops Claude Code"), true);
	await d.press(8, false); // cancel: back to the menu
	assert.equal(d.nav.view, "session");
	rerender();
	await d.press(4, false);
	rerender();
	await d.press(0, false); // back also cancels
	assert.equal(d.nav.view, "session");
	assert.deepEqual(calls, []);
	rerender();
	await d.press(4, false);
	rerender();
	await d.press(5, false);
	assert.deepEqual(calls, ["end:a"]);
	assert.deepEqual(d.nav, HOME);
	assert.equal(s.get("a"), undefined);
});

test("end confirmation: warns about a running turn or an open prompt; closes when the session goes", () => {
	const s = new SessionStore();
	start(s, "a");
	s.update("a", { agentPid: 42, agentName: "claude" });
	s.apply({ session_id: "a", hook_event_name: "UserPromptSubmit", prompt: "go" });
	const nav = { view: "end" as const, sessionId: "a", from: { view: "session" as const, sessionId: "a", from: HOME } };
	const detail = () => buildView(s.list(), nav, layout)[10].key;
	assert.match(detail().kind === "banner" ? detail().text : "", /^Its turn stops mid-way/);
	s.addPrompt({ session_id: "a", hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "ls" } });
	assert.match(detail().kind === "banner" ? detail().text : "", /^Its open prompt goes unanswered/);
	for (const c of buildView(s.list(), nav, layout)) assert.match(renderKey(c.key, { blinkOn: false, tick: 1 }), /^data:image\/svg\+xml,/);
	assert.match(renderKey({ kind: "end" }, { blinkOn: false, tick: 1 }), /^data:image\/svg\+xml,/);
	s.remove("a");
	assert.equal(buildView(s.list(), nav, layout)[0].key.kind === "nav" && buildView(s.list(), nav, layout)[0].key.icon, "exit");
});
