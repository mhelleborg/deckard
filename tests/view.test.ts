import assert from "node:assert/strict";
import { test } from "node:test";
import { DeckController, type DeckHost } from "../src/deck.js";
import { renderKey } from "../src/render.js";
import { SessionStore } from "../src/sessions.js";
import { buildView, HOME } from "../src/view.js";

const layout = { columns: 5, rows: 3 };
const start = (s: SessionStore, id: string, cwd = `X:/git/${id}`) => s.apply({ session_id: id, hook_event_name: "SessionStart", cwd });

function host(store: SessionStore) {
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
	};
	return { h, calls };
}

function deck(store: SessionStore) {
	const { h, calls } = host(store);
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
	assert.equal(cells[14].key.kind, "page");
	const page2 = buildView(s.list(), { view: "home", page: 1 }, layout);
	assert.equal(page2[1].key.kind === "session" && page2[1].key.session.id, "p13");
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
	assert.equal(cells[7].key.kind === "option" && cells[7].key.label, "Answer");
	await d.press(6, false);
	assert.deepEqual(calls, ["focus:a", "focus:a"]);
	await d.press(7, false);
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
