import assert from "node:assert/strict";
import { test } from "node:test";
import { turnSummary } from "../src/desktop.js";
import { renderInbox, renderKey, sessionStatus } from "../src/render.js";
import { firstSentence, plainReply, SessionStore, STRUGGLE_FAILS } from "../src/sessions.js";
import { buildView, HOME, resultText, toneOf, usageGauge } from "../src/view.js";

const ev = (session_id: string, hook_event_name: string, extra: object = {}) => ({ session_id, hook_event_name, cwd: "X:/git/app", ...extra });
const layout = { columns: 5, rows: 3 };
const svgText = (url: string) => decodeURIComponent(url.slice("data:image/svg+xml,".length));

test("Stop keeps the closing message: first sentence for the key, plain text for the menu", () => {
	const s = new SessionStore();
	s.apply(ev("a", "UserPromptSubmit", { prompt: "fix it" }));
	s.apply(ev("a", "Stop", { last_message: "## Done\n\nPushed **main** to `5e3061d`. All 63 tests pass.\n\n- [diff](x.html)" }));
	const a = s.get("a")!;
	assert.deepEqual(a.outcome, { summary: "Pushed main to 5e3061d", detail: "Pushed main to 5e3061d. All 63 tests pass. diff", source: "reply" });
	// The next turn starts clean.
	s.apply(ev("a", "UserPromptSubmit", { prompt: "next" }));
	assert.equal(s.get("a")!.outcome, undefined);
});

test("plain text and first sentence of a reply", () => {
	assert.equal(plainReply("Hello *there*.\n```js\ncode()\n```\n| a | b |\n> quote"), "Hello there. quote");
	assert.equal(firstSentence("One. Two."), "One");
	assert.equal(firstSentence("no full stop here"), "no full stop here");
	assert.equal(firstSentence("x".repeat(200), 10).length, 10);
});

test("a desktop turn summary replaces the line once, and never lands on a turn in progress", () => {
	const s = new SessionStore();
	s.apply(ev("a", "UserPromptSubmit", { prompt: "go" }));
	const sum = { uuid: "u1", detail: "pushed main; 63 tests green", category: "completed" };
	s.setTurnSummary("a", sum); // mid-turn: ignored
	assert.equal(s.get("a")!.outcome, undefined);
	s.apply(ev("a", "Stop", { last_message: "Long closing message. More." }));
	s.setTurnSummary("a", sum);
	assert.deepEqual(s.get("a")!.outcome, { summary: "pushed main; 63 tests green", detail: "Long closing message. More.", category: "completed", needsAction: undefined, source: "desktop" });
	// Next turn: the old summary (same uuid) is not taken again.
	s.apply(ev("a", "UserPromptSubmit", { prompt: "again" }));
	s.apply(ev("a", "Stop", { last_message: "Second. Yes." }));
	s.setTurnSummary("a", sum);
	assert.equal(s.get("a")!.outcome?.source, "reply");
	s.setTurnSummary("a", { uuid: "u2", detail: "waiting on you", needsAction: "pick a database" });
	assert.equal(s.get("a")!.outcome?.needsAction, "pick a database");
	assert.equal(sessionStatus(s.get("a")!, Date.now()), "your call");
	assert.equal(resultText(s.get("a")!)?.heading, "Your call");
});

test("desktop record: the summary counts only when it describes the latest reply", () => {
	const rec = { postTurnSummary: { status_category: "completed", status_detail: " done ", needs_action: "", summarizes_uuid: "m1" }, lastAssistantUuid: "m1" };
	assert.deepEqual(turnSummary(rec), { uuid: "m1", detail: "done", category: "completed", needsAction: undefined });
	assert.equal(turnSummary({ ...rec, lastAssistantUuid: "m2" }), undefined);
	assert.equal(turnSummary({}), undefined);
});

test("StopFailure: the key turns red with the error, the inbox counts it, a new turn clears it", () => {
	const s = new SessionStore();
	s.apply(ev("a", "UserPromptSubmit", { prompt: "go" }));
	s.apply(ev("a", "StopFailure", { error: "rate_limit", error_details: "429 Too Many Requests" }));
	const a = s.get("a")!;
	assert.deepEqual([a.status, a.attention, a.error], ["done", true, { label: "rate limited", text: "429 Too Many Requests" }]);
	assert.equal(toneOf(a), "failed");
	assert.equal(sessionStatus(a, Date.now()), "rate limited");
	assert.deepEqual([s.counts().failed, s.counts().done], [1, 0]);
	assert.match(svgText(renderInbox(s.counts(), { blinkOn: true, tick: 0 })), /failed/i);
	assert.equal(resultText(a)?.heading, "Failed");
	s.apply(ev("a", "UserPromptSubmit", { prompt: "retry" }));
	assert.equal(s.get("a")!.error, undefined);
});

test("tool calls failing in a row make a session struggling; a success or the next turn resets it", () => {
	const s = new SessionStore();
	s.apply(ev("a", "UserPromptSubmit", { prompt: "go" }));
	for (let i = 0; i < STRUGGLE_FAILS; i++) {
		s.apply(ev("a", "PreToolUse", { tool_name: "Bash" }));
		s.apply(ev("a", "PostToolUseFailure", { tool_name: "Bash", error: "Exit code 1\nError: nope" }));
	}
	const a = s.get("a")!;
	assert.deepEqual(a.failures, { count: STRUGGLE_FAILS, tool: "Bash", error: "Exit code 1" });
	assert.equal(a.tool, undefined);
	assert.equal(toneOf(a), "stalled");
	assert.equal(sessionStatus(a, Date.now()), `${STRUGGLE_FAILS}\u00d7 failed`);
	assert.equal(s.counts().stalled, 1);
	// A subagent's failures say nothing about the main agent.
	s.apply(ev("a", "PostToolUseFailure", { tool_name: "Bash", agent_id: "sub", error: "x" }));
	assert.equal(s.get("a")!.failures?.count, STRUGGLE_FAILS);
	s.apply(ev("a", "PostToolUse", { tool_name: "Read" }));
	assert.equal(s.get("a")!.failures, undefined);
});

test("an interrupted tool ends the turn (no Stop follows an interrupt)", () => {
	const s = new SessionStore();
	s.apply(ev("a", "UserPromptSubmit", { prompt: "go" }));
	s.apply(ev("a", "PreToolUse", { tool_name: "Bash" }));
	s.apply(ev("a", "PostToolUseFailure", { tool_name: "Bash", is_interrupt: true, error: "interrupted" }));
	const a = s.get("a")!;
	assert.deepEqual([a.status, a.attention, a.tool, a.failures], ["idle", false, undefined, undefined]);
});

test("auto mode denials show in the session menu while it works", () => {
	const s = new SessionStore();
	s.apply(ev("a", "UserPromptSubmit", { prompt: "go" }));
	s.apply(ev("a", "PermissionDenied", { tool_name: "Bash", tool_summary: "rm -rf build", reason: "[Irreversible Local Destruction]" }));
	assert.equal(s.get("a")!.status, "working");
	const cells = buildView(s.list(), { view: "session", sessionId: "a", from: HOME }, layout);
	const detail = cells.find((c) => c.key.kind === "banner" && c.key.id.includes(":detail:"));
	assert.ok(detail && detail.key.kind === "banner");
	assert.match(detail.key.text, /Auto mode blocked Bash: rm -rf build — Irreversible Local Destruction$/);
});

test("background work still running when the turn ended", () => {
	const s = new SessionStore();
	s.apply(ev("a", "UserPromptSubmit", { prompt: "go" }));
	s.apply(ev("a", "Stop", { last_message: "Started the build.", background_count: 2, background_tasks: [{ type: "shell", description: "npm run build" }] }));
	const a = s.get("a")!;
	assert.equal(sessionStatus(a, Date.now()), "done \u00b7 2 bg");
	assert.match(resultText(a)!.text, /2 background tasks still running \(npm run build\)/);
	s.apply(ev("a", "Stop", { last_message: "Build finished." }));
	assert.equal(s.get("a")!.background, undefined);
});

test("an unseen finished key shows its outcome under a one-line title; once seen, just the title", () => {
	const s = new SessionStore();
	s.apply(ev("a", "UserPromptSubmit", { prompt: "make the tests pass please" }));
	s.apply(ev("a", "Stop", { last_message: "All green now. Details follow." }));
	const key = { kind: "session" as const, session: s.get("a")! };
	assert.match(svgText(renderKey(key, { blinkOn: true, tick: 0 })), /All green now/);
	s.acknowledge("a");
	assert.doesNotMatch(svgText(renderKey({ kind: "session", session: s.get("a")! }, { blinkOn: true, tick: 0 })), /All green now/);
});

test("usage gauge: 5-hour and weekly, time to reset when the 5-hour window is 70% used, stale windows dropped", () => {
	const now = 1_000_000_000_000;
	assert.equal(usageGauge(undefined, now), undefined);
	assert.deepEqual(usageGauge({ fiveHour: { pct: 41, resetsAt: now + 3_600_000 }, sevenDay: { pct: 12 }, at: now }, now), { text: "5h 41% \u00b7 7d 12%", fraction: 0.41 });
	assert.deepEqual(usageGauge({ fiveHour: { pct: 85, resetsAt: now + 80 * 60_000 }, sevenDay: { pct: 12 }, at: now }, now), { text: "5h 85% \u00b7 1h20", fraction: 0.85 });
	// The 5-hour window has reset since it was reported: only the weekly one is shown.
	assert.deepEqual(usageGauge({ fiveHour: { pct: 95, resetsAt: now - 1 }, sevenDay: { pct: 30 }, at: now - 10 }, now), { text: "7d 30%", fraction: 0.3 });
	assert.equal(usageGauge({ sevenDay: { pct: 30 }, at: now - 13 * 3_600_000 }, now), undefined);
});

test("usage reaches the Home exit key and the inbox; stats reach the Diff key", () => {
	const s = new SessionStore();
	s.apply(ev("a", "SessionStart"));
	const now = Date.now();
	s.setUsage({ fiveHour: { pct: 41 }, sevenDay: { pct: 12 }, at: now }, "a", { cost: 1.2, added: 120, removed: 30 });
	const home = buildView(s.list(), HOME, layout, now, [], [], s.usage);
	assert.ok(home[0].key.kind === "nav" && home[0].key.usage?.text === "5h 41% \u00b7 7d 12%");
	assert.match(svgText(renderKey(home[0].key, { blinkOn: true, tick: 0, now })), /5h 41%/);
	assert.match(svgText(renderInbox(s.counts(), { blinkOn: true, tick: 0 }, usageGauge(s.usage, now))), /5h 41%/);
	const menu = buildView(s.list(), { view: "session", sessionId: "a", from: HOME }, layout, now);
	const diff = menu.find((c) => c.key.kind === "diff");
	assert.ok(diff);
	assert.match(svgText(renderKey(diff.key, { blinkOn: true, tick: 0 })), /\+120 \u221230/);
});
