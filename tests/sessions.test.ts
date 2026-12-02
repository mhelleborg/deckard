import assert from "node:assert/strict";
import { test } from "node:test";
import { projectOf } from "../src/project.js";
import { digestToolInput, SessionStore } from "../src/sessions.js";

const ev = (session_id: string, hook_event_name: string, extra: object = {}) => ({ session_id, hook_event_name, cwd: "X:/git/app", ...extra });

test("projects group worktrees under their repository", () => {
	assert.deepEqual(projectOf("X:\\Work\\GreenLee\\.claude\\worktrees\\epic-darwin"), { project: "GreenLee", worktree: "epic-darwin" });
	assert.deepEqual(projectOf("X:/git/deckard"), { project: "deckard" });
	assert.deepEqual(projectOf(undefined), { project: "unknown" });
});

test("lifecycle: prompt -> working -> done -> acknowledged", () => {
	const s = new SessionStore();
	s.apply(ev("a", "SessionStart"));
	assert.equal(s.get("a")!.status, "idle");
	s.apply(ev("a", "UserPromptSubmit", { prompt: "  fix   the\nbug " }));
	assert.equal(s.get("a")!.status, "working");
	assert.equal(s.get("a")!.firstPrompt, "fix the bug");
	s.apply(ev("a", "Stop"));
	assert.deepEqual([s.get("a")!.status, s.get("a")!.attention], ["done", true]);
	s.acknowledge("a");
	assert.deepEqual([s.get("a")!.status, s.get("a")!.attention], ["idle", false]);
	s.apply(ev("a", "SessionEnd"));
	assert.equal(s.get("a"), undefined);
});

test("sessions keep first-seen order regardless of urgency", () => {
	const s = new SessionStore();
	s.apply(ev("a", "SessionStart"));
	s.apply(ev("b", "SessionStart"));
	s.apply(ev("b", "Notification", { notification_type: "elicitation_dialog" }));
	assert.deepEqual(s.list().map((x) => x.id), ["a", "b"]);
});

test("deck answer resolves the hook's decision", async () => {
	const s = new SessionStore();
	const { prompt, decision } = s.addPrompt(ev("a", "PermissionRequest", { tool_name: "Bash", tool_input: { command: "rm -rf build" } }));
	assert.equal(prompt.kind, "permission");
	assert.equal(prompt.detail, "rm -rf build");
	assert.equal(s.get("a")!.status, "waiting");
	s.answer("a", prompt.id, { behavior: "allow" });
	assert.deepEqual(await decision, { behavior: "allow" });
	assert.equal(s.get("a")!.status, "working");
	assert.equal(s.get("a")!.prompts.length, 0);
});

test("PostToolUse for the same input clears the prompt (answered on screen)", async () => {
	const s = new SessionStore();
	const input = { command: "ls", description: "list" };
	const { decision } = s.addPrompt(ev("a", "PermissionRequest", { tool_name: "Bash", tool_input: input }));
	s.apply(ev("a", "PostToolUse", { tool_name: "Bash", tool_digest: digestToolInput({ ...input }) }));
	assert.equal(await decision, null);
	assert.equal(s.get("a")!.status, "working");
});

test("PostToolUse of another tool leaves the prompt open", () => {
	const s = new SessionStore();
	s.addPrompt(ev("a", "PermissionRequest", { tool_name: "Bash", tool_input: { command: "ls" } }));
	s.apply(ev("a", "PostToolUse", { tool_name: "Read", tool_digest: digestToolInput({ file_path: "x" }) }));
	assert.equal(s.get("a")!.prompts.length, 1);
	assert.equal(s.get("a")!.status, "waiting");
});

test("AskUserQuestion becomes a question prompt; digest ignores answers", () => {
	const s = new SessionStore();
	const tool_input = { questions: [{ question: "Color?", header: "Color", multiSelect: false, options: [{ label: "Red" }, { label: "Blue", description: "the sky" }] }] };
	const { prompt } = s.addPrompt(ev("a", "PermissionRequest", { tool_name: "AskUserQuestion", tool_input }));
	assert.equal(prompt.kind, "question");
	assert.equal(prompt.title, "Color");
	assert.equal(prompt.questions[0].options[1].description, "the sky");
	assert.equal(digestToolInput({ ...tool_input, answers: { "Color?": "Red" } }), prompt.digest);
});

test("Stop and cancel release open prompts with no decision", async () => {
	const s = new SessionStore();
	const a = s.addPrompt(ev("a", "PermissionRequest", { tool_name: "Bash", tool_input: { command: "x" } }));
	s.apply(ev("a", "Stop"));
	assert.equal(await a.decision, null);
	const b = s.addPrompt(ev("b", "PermissionRequest", { tool_name: "Bash", tool_input: { command: "y" } }));
	s.cancelPrompt(b.prompt.id);
	assert.equal(await b.decision, null);
	assert.equal(s.get("b")!.status, "working");
});

test("permission_prompt notification does not override a known prompt", () => {
	const s = new SessionStore();
	s.addPrompt(ev("a", "PermissionRequest", { tool_name: "Bash", tool_input: { command: "x" } }));
	s.apply(ev("a", "Notification", { notification_type: "permission_prompt", message: "Claude needs your permission" }));
	assert.equal(s.get("a")!.message, undefined);
	assert.equal(s.get("a")!.prompts.length, 1);
});
