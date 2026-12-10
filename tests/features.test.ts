import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { encodeProjectDir, isNoise, launchCommand, launchesInWindowsTerminal, ProjectCatalog, sortProjects, type KnownProject } from "../src/catalog.js";
import { collectDiff, parseBranch, parseDiff, renderDiffPage } from "../src/diff.js";
import { projectOf } from "../src/project.js";
import { isStalled, SessionStore, STALL_MS, type AgentEvent } from "../src/sessions.js";
import { contextFromTranscript, contextLimit } from "../src/transcript.js";

const ev = (id: string, name: string, extra: Partial<AgentEvent> = {}): AgentEvent => ({ session_id: id, hook_event_name: name, cwd: "X:/git/p", ...extra });

test("activity: PreToolUse names the running tool, PostToolUse clears it, Stop ends the turn", () => {
	const s = new SessionStore();
	s.apply(ev("a", "UserPromptSubmit", { prompt: "go" }));
	const a = s.get("a")!;
	assert.ok(a.turnStartedAt);
	s.apply(ev("a", "PreToolUse", { tool_name: "Bash", tool_summary: "Run tests" }));
	assert.deepEqual([a.tool?.name, a.tool?.summary], ["Bash", "Run tests"]);
	s.apply(ev("a", "PostToolUse", { tool_name: "Bash" }));
	assert.equal(a.tool, undefined);
	s.apply(ev("a", "PreToolUse", { tool_name: "Edit" }));
	s.apply(ev("a", "Stop"));
	assert.equal(a.tool, undefined);
	assert.ok(a.turnEndedAt! >= a.turnStartedAt!);
});

test("subagents: counted from start to stop; their tool calls do not touch the main agent's state", () => {
	const s = new SessionStore();
	s.apply(ev("a", "UserPromptSubmit", { prompt: "go" }));
	s.apply(ev("a", "PreToolUse", { tool_name: "Agent" }));
	s.apply(ev("a", "SubagentStart", { agent_id: "x1", agent_type: "Explore" }));
	s.apply(ev("a", "SubagentStart", { agent_id: "x2", agent_type: "Plan" }));
	s.apply(ev("a", "SubagentStart", { agent_id: "x2", agent_type: "Plan" })); // duplicate
	const a = s.get("a")!;
	assert.equal(a.subagents?.length, 2);
	s.apply(ev("a", "PreToolUse", { tool_name: "Grep", agent_id: "x1" }));
	assert.equal(a.tool?.name, "Agent");
	s.apply(ev("a", "SubagentStop", { agent_id: "x1" }));
	assert.deepEqual(a.subagents?.map((x) => x.id), ["x2"]);

	// A background subagent keeps working after the turn: the session stays done and unseen.
	s.apply(ev("a", "Stop"));
	s.apply(ev("a", "PostToolUse", { tool_name: "Read", agent_id: "x2" }));
	assert.equal(a.status, "done");
	assert.equal(a.attention, true);
});

test("subagent tool call that resolves a prompt sends the session back to working", () => {
	const s = new SessionStore();
	const { prompt } = s.addPrompt(ev("a", "PermissionRequest", { tool_name: "Bash", tool_input: { command: "ls" } }));
	s.apply(ev("a", "PostToolUse", { tool_name: "Bash", tool_digest: prompt.digest, agent_id: "x1" }));
	assert.equal(s.get("a")!.status, "working");
	assert.equal(s.get("a")!.prompts.length, 0);
});

test("compaction: PreCompact marks it, the next event clears it", () => {
	const s = new SessionStore();
	s.apply(ev("a", "UserPromptSubmit", { prompt: "go" }));
	s.apply(ev("a", "PreCompact", { trigger: "auto" }));
	assert.ok(s.get("a")!.compactingSince);
	s.apply(ev("a", "SessionStart", { source: "compact" }));
	assert.equal(s.get("a")!.compactingSince, undefined);
});

test("stalled: working with no event or transcript write for a while; transcript writes count as activity", () => {
	const s = new SessionStore();
	s.apply(ev("a", "UserPromptSubmit", { prompt: "go" }));
	const a = s.get("a")!;
	const later = a.updatedAt + STALL_MS + 1000;
	assert.equal(isStalled(a, a.updatedAt + 1000), false);
	assert.equal(isStalled(a, later), true);
	assert.equal(s.counts(later).stalled, 1);
	assert.equal(s.counts(later).working, 0);
	s.setTranscriptInfo("a", { transcriptAt: later - 1000 });
	assert.equal(isStalled(a, later), false);
	s.apply(ev("a", "Stop"));
	assert.equal(isStalled(a, later + STALL_MS * 2), false);
});

test("restore forgets subagents and compaction (their end events may have been missed)", () => {
	const s = new SessionStore();
	s.apply(ev("a", "SubagentStart", { agent_id: "x" }));
	s.apply(ev("a", "PreCompact"));
	const t = new SessionStore();
	t.restore(JSON.parse(JSON.stringify(s.snapshot())));
	assert.equal(t.get("a")!.subagents, undefined);
	assert.equal(t.get("a")!.compactingSince, undefined);
});

test("projectOf: desktop app worktrees count as their repository", () => {
	assert.deepEqual(projectOf("C:\\Users\\me\\.claude-worktrees\\Stylus\\keen-ramanujan"), { project: "Stylus", worktree: "keen-ramanujan" });
	assert.deepEqual(projectOf("C:/Users/me/.claude-worktrees/Stylus/keen-ramanujan/src"), { project: "Stylus", worktree: "keen-ramanujan" });
});

test("transcript: context from the last main-agent message, or what compaction left", () => {
	const usage = (model: string, n: number, side = false) =>
		JSON.stringify({ type: "assistant", isSidechain: side, message: { model, usage: { input_tokens: 2, cache_creation_input_tokens: 1000, cache_read_input_tokens: n, output_tokens: 50 } } });
	const text = [usage("claude-opus-5-5", 100_000), JSON.stringify({ type: "user", message: { content: "hi" } }), usage("claude-opus-5-5", 999_999, true), '{"type":"assis'].join("\n");
	assert.deepEqual(contextFromTranscript(text), { tokens: 101_002, limit: 1_000_000 });
	const compacted = text + "\n" + JSON.stringify({ type: "system", subtype: "compact_boundary", compactMetadata: { preTokens: 800_000, postTokens: 27_000 } });
	assert.equal(contextFromTranscript(compacted)?.tokens, 27_000);
	assert.equal(contextFromTranscript("nothing here"), undefined);
	assert.equal(contextFromTranscript(usage("claude-sonnet-4-5", 50_000))?.limit, 200_000);
});

test("transcript: context limit by model, override, and never below use", () => {
	assert.equal(contextLimit("claude-opus-5-5", 10), 1_000_000);
	assert.equal(contextLimit("claude-fable-5-2", 10), 1_000_000);
	assert.equal(contextLimit("claude-sonnet-4-5[1m]", 10), 1_000_000);
	assert.equal(contextLimit("claude-sonnet-4-5", 10), 200_000);
	assert.equal(contextLimit("claude-sonnet-4-5", 300_000), 1_000_000);
	assert.equal(contextLimit("claude-opus-5-5", 10, 400_000), 400_000);
});

test("catalog: folder encoding, noise filter, ordering", () => {
	assert.equal(encodeProjectDir("X:\\git\\deckard"), "X--git-deckard");
	const env = { tmp: "C:/Temp", appData: "C:/Users/me/AppData/Roaming", localAppData: "C:/Users/me/AppData/Local" };
	assert.equal(isNoise("C:/Users/me/.claude-worktrees/Stylus/x", env), true);
	assert.equal(isNoise("X:/git/deckard/.claude/worktrees/w1", env), true);
	assert.equal(isNoise("C:/Users/me/AppData/Roaming/Claude/scratch/abc", env), true);
	assert.equal(isNoise("C:/Temp/claude/xyz", env), true);
	assert.equal(isNoise("X:/git/deckard", env), false);
	const p = (name: string, lastUsed: number, pinned = false): KnownProject => ({ name, path: `X:/${name}`, parent: "X:/", lastUsed, pinned });
	assert.deepEqual(sortProjects([p("old", 1), p("pin", 0, true), p("new", 9)]).map((x) => x.name), ["pin", "new", "old"]);
});

test("catalog: launch command (Windows Terminal, console fallback, configured)", () => {
	assert.deepEqual(launchCommand("X:/a;b", {}, "win32", true), { file: "wt.exe", args: ["-w", "0", "nt", "-d", "X:/a\\;b", "claude"] });
	assert.deepEqual(launchCommand("X:/my dir", {}, "win32", false)?.args, ["/c", "start", '""', "/D", '"X:/my dir"', "cmd", "/k", "claude"]);
	assert.deepEqual(launchCommand("/src/x", { launch: ["kitty", "--directory", "{dir}", "claude"] }, "linux", false), { file: "kitty", args: ["--directory", "/src/x", "claude"] });
	assert.equal(launchCommand("/src/x", {}, "darwin", false), undefined);
	// Resuming: the extra arguments follow `claude`, or the configured command.
	const resume = ["--resume", "11111111-1111-4111-8111-111111111111"];
	assert.deepEqual(launchCommand("X:/a", {}, "win32", true, resume)?.args.slice(-3), ["claude", ...resume]);
	assert.deepEqual(launchCommand("X:/a", {}, "win32", false, resume)?.args.slice(-3), ["claude", ...resume]);
	assert.deepEqual(launchCommand("/x", { launch: ["kitty", "{dir}", "claude"] }, "linux", false, resume)?.args, ["/x", "claude", ...resume]);
});

test("catalog: which launches open Windows Terminal tabs (so the deck picks the window first)", () => {
	assert.equal(launchesInWindowsTerminal({}, "win32", true), true);
	assert.equal(launchesInWindowsTerminal({}, "win32", false), false);
	assert.equal(launchesInWindowsTerminal({ launch: ["C:/tools/wt.exe", "-w", "0", "nt", "claude"] }, "win32", false), true);
	assert.equal(launchesInWindowsTerminal({ launch: ["kitty", "{dir}", "claude"] }, "linux", false), false);
});

test("history: transcript title (custom, then Claude's, then first prompt), folder, and nothing for empty sessions", async () => {
	const { parseTranscript, SessionHistory } = await import("../src/history.js");
	const line = (o: object) => JSON.stringify(o);
	const user = (content: unknown, extra = {}) => line({ type: "user", cwd: "X:\\git\\deckard", message: { role: "user", content }, ...extra });
	const head = [
		line({ type: "mode", mode: "normal" }),
		user("<local-command-caveat>x</local-command-caveat>", { isMeta: true }),
		user("<command-name>/clear</command-name>"),
		user([{ type: "tool_result", content: "x" }]),
		user("  Add a restore key\nnext to new session "),
	].join("\n");
	assert.deepEqual(parseTranscript(head), { cwd: "X:\\git\\deckard", title: "Add a restore key next to new session" });
	const titled = head + "\n" + line({ type: "ai-title", aiTitle: "Restore key" });
	assert.equal(parseTranscript(titled)?.title, "Restore key");
	// The tail starts mid-line: its first line is dropped; the latest custom title wins.
	const tail = 'le":"cut"}\n' + line({ type: "custom-title", customTitle: "Mine" }) + "\n" + '{"type":"ai-ti';
	assert.equal(parseTranscript(titled, tail)?.title, "Mine");
	assert.equal(parseTranscript(line({ type: "mode" }) + "\n" + user("<command-name>/clear</command-name>")), undefined);
	assert.equal(parseTranscript(user("Run 0.42", { entrypoint: "sdk-cli" })), undefined);
	assert.equal(parseTranscript(user("hi", { entrypoint: "cli" }))?.title, "hi");

	const root = mkdtempSync(path.join(os.tmpdir(), "deckard-hist-"));
	try {
		const dir = path.join(root, "X--git-deckard");
		mkdirSync(dir, { recursive: true });
		const a = "11111111-1111-4111-8111-111111111111";
		const b = "22222222-2222-4222-8222-222222222222";
		writeFileSync(path.join(dir, `${a}.jsonl`), titled);
		writeFileSync(path.join(dir, `${b}.jsonl`), head);
		writeFileSync(path.join(dir, "not-a-session.jsonl"), head);
		writeFileSync(path.join(dir, "33333333-3333-4333-8333-333333333333.jsonl"), line({ type: "mode" }));
		utimesSync(path.join(dir, `${a}.jsonl`), 1000, 1000);
		const h = new SessionHistory(undefined, root, {});
		await h.refresh();
		assert.deepEqual(h.list().map((p) => [p.id, p.title, p.project]), [
			[b, "Add a restore key next to new session", "deckard"],
			[a, "Restore key", "deckard"],
		]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("catalog: reads ~/.claude.json, drops missing and worktree folders, pins and hides from projects.json", async () => {
	const root = mkdtempSync(path.join(os.tmpdir(), "deckard-cat-"));
	try {
		const repo = (n: string) => (mkdirSync(path.join(root, "git", n), { recursive: true }), path.join(root, "git", n));
		const [a, b, c] = [repo("alpha"), repo("beta"), repo("gamma")];
		const wt = path.join(b, ".claude", "worktrees", "w1");
		mkdirSync(wt, { recursive: true });
		const transcripts = path.join(root, "projects");
		for (const [dir, t] of [
			[a, 1000],
			[b, 3000],
		] as const) {
			mkdirSync(path.join(transcripts, encodeProjectDir(dir)), { recursive: true });
			utimesSync(path.join(transcripts, encodeProjectDir(dir)), t, t);
		}
		const claudeJson = path.join(root, "claude.json");
		writeFileSync(claudeJson, JSON.stringify({ projects: { [a]: {}, [b]: {}, [c]: {}, [wt]: {}, [path.join(root, "gone")]: {} } }));
		const config = path.join(root, "projects.json");
		writeFileSync(config, JSON.stringify({ pinned: [c], hidden: [a] }));
		const cat = new ProjectCatalog(undefined, { claudeJson, transcripts, config }, {});
		await cat.refresh();
		assert.deepEqual(cat.list().map((p) => [p.name, p.pinned]), [
			["gamma", true],
			["beta", false],
		]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("diff: branch line and unified diff parsing", () => {
	assert.deepEqual(parseBranch("main...origin/main [ahead 2, behind 1]"), { branch: "main", upstream: "origin/main", ahead: 2, behind: 1 });
	assert.deepEqual(parseBranch("feature"), { branch: "feature", upstream: undefined, ahead: 0, behind: 0 });
	assert.deepEqual(parseBranch("No commits yet on main"), { branch: "main", upstream: undefined, ahead: 0, behind: 0 });
	const files = parseDiff(
		[
			"diff --git a/src/x.ts b/src/x.ts",
			"index 1..2 100644",
			"--- a/src/x.ts",
			"+++ b/src/x.ts",
			"@@ -1,2 +1,2 @@",
			" keep",
			"-old",
			"+new",
			"+++ looks like a header but is content",
			"diff --git a/img.png b/img.png",
			"Binary files a/img.png and b/img.png differ",
			"",
		].join("\n"),
	);
	assert.equal(files.length, 2);
	assert.deepEqual([files[0].path, files[0].added, files[0].deleted, files[0].lines.length], ["src/x.ts", 2, 1, 5]);
	assert.equal(files[1].binary, true);
	const html = renderDiffPage({ ahead: 0, behind: 0, unpushed: [], files, untracked: [], truncated: false, branch: "<b>" }, { title: "<script>", cwd: "X:/p", at: 0 });
	assert.ok(!html.includes("<script>") && html.includes("Diff · &lt;script&gt;") && html.includes("&lt;b&gt;"));
	assert.match(html, /Content-Security-Policy/);
});

test("diff: collects tracked, staged and new files from a real repository", async (t) => {
	try {
		execFileSync("git", ["--version"], { stdio: "ignore" });
	} catch {
		return t.skip("git not installed");
	}
	const dir = mkdtempSync(path.join(os.tmpdir(), "deckard-diff-"));
	try {
		const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir, stdio: "ignore" });
		git("init", "-q");
		writeFileSync(path.join(dir, "a.txt"), "one\ntwo\n");
		git("add", ".");
		git("commit", "-q", "-m", "first");
		writeFileSync(path.join(dir, "a.txt"), "one\nTWO\n");
		writeFileSync(path.join(dir, "new.txt"), "hello\n");
		const d = await collectDiff(dir);
		assert.equal(d.error, undefined);
		assert.match(d.head ?? "", /first$/);
		assert.deepEqual(
			d.files.map((f) => [f.path, f.added, f.deleted]),
			[
				["a.txt", 1, 1],
				["new.txt", 1, 0],
			],
		);
		assert.deepEqual(d.untracked, ["new.txt"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("diff: outside a repository it says so", async () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), "deckard-nogit-"));
	try {
		const d = await collectDiff(dir, async () => ({ code: 128, out: "" }));
		assert.match(d.error ?? "", /Not a git repository/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("projects view: a session counts for the deepest folder holding it, worktrees for their repo", async () => {
	const { projectFor } = await import("../src/view.js");
	const p = (dir: string, name: string) => ({ path: dir, name, parent: "", lastUsed: 0, pinned: false });
	const projects = [p("X:/git", "git"), p("X:/git/deckard", "deckard"), p("X:/git/Stylus", "Stylus")];
	const s = new SessionStore();
	s.apply(ev("a", "SessionStart", { cwd: "X:/git/deckard/src" }));
	s.apply(ev("b", "SessionStart", { cwd: "C:/Users/me/.claude-worktrees/Stylus/keen" }));
	s.apply(ev("c", "SessionStart", { cwd: "X:/git/other" }));
	assert.equal(projectFor(s.get("a")!, projects)?.name, "deckard");
	assert.equal(projectFor(s.get("b")!, projects)?.name, "Stylus");
	assert.equal(projectFor(s.get("c")!, projects)?.name, "git");
});

test("diff pages are throwaway: written to the temp folder, expired ones pruned", async () => {
	const { DIFF_DIR, pruneDiffs } = await import("../src/diff.js");
	assert.equal(DIFF_DIR, path.join(os.tmpdir(), "deckard-diffs"));
	const dir = mkdtempSync(path.join(os.tmpdir(), "deckard-prune-"));
	try {
		for (const n of ["diff-old.html", "diff-new.html", "other.html"]) writeFileSync(path.join(dir, n), "x");
		const old = (Date.now() - 11 * 60_000) / 1000;
		utimesSync(path.join(dir, "diff-old.html"), old, old);
		utimesSync(path.join(dir, "other.html"), old, old);
		assert.equal(await pruneDiffs(dir), 1);
		assert.deepEqual(readdirSync(dir).sort(), ["diff-new.html", "other.html"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

const reply = (id: string, tokens: number, out = 100) =>
	JSON.stringify({ type: "assistant", message: { id, model: "claude-opus-5-5", usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: tokens, output_tokens: out } } });
const said = (text: string) => JSON.stringify({ type: "user", message: { role: "user", content: text } });
const toolResult = () => JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", content: "ok" }] } });

test("context scanner: history, growth per turn, compactions, dedupe of multi-line replies", async () => {
	const { ContextScanner } = await import("../src/transcript.js");
	const s = new ContextScanner();
	const lines = [
		said("start"),
		reply("m1", 100_000),
		reply("m1", 100_000), // same reply, second content block
		toolResult(),
		reply("m2", 120_000),
		said("<task-notification>machine</task-notification>"), // not a turn
		said("next"),
		reply("m3", 150_000),
		said("again"),
		reply("m4", 180_000),
	];
	const text = lines.join("\n") + "\n";
	// Fed in awkward pieces: lines split across chunks.
	for (let i = 0; i < text.length; i += 37) s.feed(text.slice(i, i + 37));
	let r = s.result()!;
	assert.deepEqual(r.history, [100_000, 120_000, 150_000, 180_000]);
	assert.equal(r.outputTokens, 400);
	assert.equal(r.turns, 2);
	assert.equal(r.perTurn, 30_000); // 120k at "next" -> 180k now, over 2 turns
	assert.equal(r.compactions, 0);
	assert.equal(r.limit, 1_000_000);

	s.feed(JSON.stringify({ type: "system", subtype: "compact_boundary", compactMetadata: { trigger: "auto", preTokens: 800_000, postTokens: 30_000 } }) + "\n");
	r = s.result()!;
	assert.deepEqual([r.tokens, r.compactions, r.compactAt, r.turns, r.perTurn], [30_000, 1, 800_000, 0, undefined]);
	assert.equal(r.history.at(-1), 30_000);
});

test("context: turns left before the last compaction size, else before the window is full", async () => {
	const { turnsLeft, formatTokens } = await import("../src/view.js");
	assert.deepEqual(turnsLeft({ tokens: 500_000, limit: 1_000_000, perTurn: 50_000, compactAt: 800_000 }), { turns: 6, until: "compact" });
	assert.deepEqual(turnsLeft({ tokens: 500_000, limit: 1_000_000, perTurn: 50_000 }), { turns: 10, until: "full" });
	assert.equal(turnsLeft({ tokens: 500_000, limit: 1_000_000 }), undefined);
	assert.deepEqual([formatTokens(950), formatTokens(42_400), formatTokens(1_000_000), formatTokens(1_250_000)], ["950", "42k", "1M", "1.3M"]);
});

test("context: the transcript file is read incrementally, and from scratch when it shrinks", async () => {
	const { updateScanner } = await import("../src/transcript.js");
	const dir = mkdtempSync(path.join(os.tmpdir(), "deckard-tx-"));
	try {
		const file = path.join(dir, "t.jsonl");
		writeFileSync(file, said("hi") + "\n" + reply("a", 10_000) + "\n" + reply("b", 20_000).slice(0, 30));
		let s = await updateScanner(file);
		assert.equal(s.result()?.tokens, 10_000);
		writeFileSync(file, said("hi") + "\n" + reply("a", 10_000) + "\n" + reply("b", 20_000) + "\n");
		const same = await updateScanner(file, s);
		assert.equal(same, s);
		assert.deepEqual(s.result()?.history, [10_000, 20_000]);
		writeFileSync(file, reply("z", 5_000) + "\n");
		s = await updateScanner(file, s);
		assert.deepEqual(s.result()?.history, [5_000]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("session menu: Context key at the end of the row; the session key's bar marks the last compaction", async () => {
	const s = new SessionStore();
	s.apply(ev("a", "UserPromptSubmit", { prompt: "go" }));
	s.setTranscriptInfo("a", { context: { tokens: 450_000, limit: 1_000_000, history: [100_000, 300_000, 450_000], compactions: 2, compactAt: 800_000, perTurn: 40_000, turns: 3, outputTokens: 1 } });
	const { buildView, HOME } = await import("../src/view.js");
	const { renderKey } = await import("../src/render.js");
	const cells = buildView(s.list(), { view: "session", sessionId: "a", from: HOME }, { columns: 5, rows: 3 });
	const key = cells[9].key;
	assert.equal(key.kind, "context");
	const svg = decodeURIComponent(renderKey(key, { blinkOn: true, tick: 0 }));
	for (const want of ["45%", "450k / 1M", "~8 turns left", "polyline"]) assert.ok(svg.includes(want), want);
	const sessionSvg = decodeURIComponent(renderKey({ kind: "session", session: s.get("a")! }, { blinkOn: true, tick: 0 }));
	assert.ok(sessionSvg.includes(`x="114" y="8" width="3"`)); // 800k of 1M across 144 px
});

test("process chain: the agent is the claude process (its name kept, so only it can be ended), else the first non-shell", async () => {
	const { interpretChain } = await import("../src/winhelper.js");
	const p = (pid: number, name: string, hwnd = 0) => ({ pid, name, hwnd, title: hwnd ? "Terminal" : "" });
	assert.deepEqual(interpretChain([p(3, "bash"), p(2, "claude"), p(1, "pwsh"), p(9, "WindowsTerminal", 77)]), { agentPid: 2, agentName: "claude", hwnd: 77, windowTitle: "Terminal" });
	// An npm install runs as node, which counts as a shell: the agent found is the terminal, never to be ended.
	assert.equal(interpretChain([p(2, "node"), p(1, "pwsh"), p(9, "WindowsTerminal", 77)]).agentName, "WindowsTerminal");
});

test("banner text: the corner (status, progress) keeps the top of the last slice to itself, like the heading the first", async () => {
	const { flowText } = await import("../src/render.js");
	// Room for lines in a key under a heading or corner band (46 px), at a given size.
	const under = (size: number) => Math.floor((144 - 46 - 6) / (size + 4));
	const long = "Add an End key to the session menu so finished sessions can be closed from the deck without the terminal";
	const plain = flowText(long, 2, true);
	assert.ok(plain.boxes[1].length > under(plain.size)); // without the corner, text runs up into its band
	const cornered = flowText(long, 2, true, 30, 0.56, true);
	assert.ok(cornered.boxes[1].length <= under(cornered.size));
	assert.equal(cornered.boxes.flat().join(" "), long);
});
