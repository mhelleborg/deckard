import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { briefArgs, BriefRunner, extractHtml, parseResult, pruneBriefs } from "../src/brief.js";
import { SessionStore } from "../src/sessions.js";

test("extractHtml: takes the document out of surrounding text and adds a no-network CSP", () => {
	const html = extractHtml("Here you go:\n```html\n<!DOCTYPE html><html><head><title>t</title></head><body>hi</body></html>\n```");
	assert.match(html, /^<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'/);
	assert.match(html, /<\/html>$/);
	assert.match(extractHtml("<html><body>x</body></html>"), /^<html><head><meta http-equiv="Content-Security-Policy"/);
});

test("extractHtml: plain text is wrapped and escaped", () => {
	assert.match(extractHtml("a <b> & c"), /<pre[^>]*>a &lt;b&gt; &amp; c<\/pre>/);
	assert.throws(() => extractHtml("   "));
});

test("parseResult: reads the json result, rejects errors", () => {
	assert.equal(parseResult('noise\n{"type":"result","result":"<html></html>","is_error":false}\n').text, "<html></html>");
	const r = parseResult('{"result":"","structured_output":{"headline":"h","goal":{"request":"r"}},"total_cost_usd":0.5}');
	assert.equal(r.structured?.headline, "h");
	assert.equal(r.structured?.goal.request, "r");
	assert.equal(parseResult('{"result":"","structured_output":{"headline":"h"}}').structured, undefined); // no goal: not a brief
	assert.equal(r.costUsd, 0.5);
	assert.throws(() => parseResult('{"is_error":true,"subtype":"error_max_turns"}'), /error_max_turns/);
	assert.throws(() => parseResult(""));
});

test("briefArgs: an unsaved fork that keeps the session's request prefix (cache) and is guarded read-only", () => {
	const args = briefArgs("abc", { model: "claude-opus-5-5", node: "node", guard: "g.mjs" });
	for (const flag of ["-p", "--fork-session", "--no-session-persistence"]) assert.ok(args.includes(flag), flag);
	assert.equal(args[args.indexOf("--resume") + 1], "abc");
	assert.equal(args[args.indexOf("--model") + 1], "claude-opus-5-5");
	assert.equal(args[args.indexOf("--permission-mode") + 1], "dontAsk");
	// Each of these changes the tool list, so the fork would miss the session's cache.
	for (const flag of ["--tools", "--strict-mcp-config", "--disallowedTools", "--json-schema"]) assert.ok(!args.includes(flag), flag);
	const settings = JSON.parse(args[args.indexOf("--settings") + 1]);
	assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, '"node" "g.mjs"');
	assert.ok(!args.some((a) => /^(Edit|Write)/.test(a)));
	assert.ok(!briefArgs("abc").includes("--model"));
});

test("parseResult: brief JSON from the reply text, usage for the cache share", () => {
	const brief = { headline: "h", status: "weird", goal: { request: "r" }, done: [{ title: "t" }] };
	const fence = "```";
	const r = parseResult(JSON.stringify({ result: "Here:\n" + fence + "json\n" + JSON.stringify(brief) + "\n" + fence, usage: { input_tokens: 2, cache_read_input_tokens: 98, cache_creation_input_tokens: 0, output_tokens: 5 } }));
	assert.equal(r.structured?.status, "working");
	assert.deepEqual(r.structured?.done[0].evidence, []);
	assert.deepEqual(r.structured?.verification, { verified: [], unverified: [] });
	assert.equal(r.usage?.cacheRead, 98);
	assert.equal(parseResult(JSON.stringify({ result: "<html><body>x</body></html>" })).structured, undefined);
});

function fakeClaude(reply: string, code = 0) {
	const calls: { cmd: string; args: string[]; cwd?: string; env?: NodeJS.ProcessEnv; stdin: string }[] = [];
	const spawn = ((cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv }) => {
		const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kill() {} });
		const call = { cmd, args, cwd: opts.cwd, env: opts.env, stdin: "" };
		calls.push(call);
		child.stdin.on("data", (d) => (call.stdin += d));
		child.stdin.on("finish", () =>
			setImmediate(() => {
				child.stdout.end(JSON.stringify({ type: "result", is_error: code !== 0, result: reply }));
				setImmediate(() => child.emit("close", code));
			}),
		);
		return child;
	}) as never;
	return { spawn, calls };
}

const until = async (cond: () => boolean) => {
	for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
	assert.ok(cond(), "timed out");
};

test("runner: writes the brief, lights it, opens it on the next press, rewrites when forced", async () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), "deckard-brief-"));
	try {
		const store = new SessionStore();
		store.apply({ session_id: "s1", hook_event_name: "SessionStart", cwd: dir });
		const opened: string[] = [];
		const { spawn, calls } = fakeClaude("<!DOCTYPE html><html><head></head><body>brief</body></html>");
		const runner = new BriefRunner({ store, log: () => {}, open: async (f) => void opened.push(f), spawn, dir });

		assert.equal(await runner.request(store.get("s1")!), "started");
		assert.equal(store.get("s1")!.brief?.status, "running");
		assert.equal(await runner.request(store.get("s1")!), "busy");
		await until(() => store.get("s1")!.brief?.status === "ready");

		const b = store.get("s1")!.brief!;
		assert.equal(b.seen, false);
		assert.match(readFileSync(b.file!, "utf8"), /brief/);
		assert.equal(calls[0].cwd, dir);
		assert.equal(calls[0].env?.DECKARD_HOOK, "off");
		assert.match(calls[0].stdin, /Needs you/);
		assert.match(calls[0].stdin, /matches this JSON Schema/);

		assert.equal(await runner.request(store.get("s1")!), "opened");
		assert.deepEqual(opened, [b.file]);
		assert.equal(store.get("s1")!.brief!.seen, true);

		assert.equal(await runner.request(store.get("s1")!, true), "started");
		await until(() => store.get("s1")!.brief?.status === "ready");
		assert.equal(calls.length, 2);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("runner: a failed fork keeps the previous brief, or reports failure", async () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), "deckard-brief-"));
	try {
		const store = new SessionStore();
		store.apply({ session_id: "s1", hook_event_name: "SessionStart", cwd: dir });
		const { spawn } = fakeClaude("boom", 1);
		const runner = new BriefRunner({ store, log: () => {}, open: async () => {}, spawn, dir });
		runner.start(store.get("s1")!);
		await until(() => store.get("s1")!.brief?.status === "failed");

		store.setBrief("s1", { status: "ready", startedAt: 1, finishedAt: 2, file: "old.html", seen: true });
		runner.start(store.get("s1")!);
		await until(() => store.get("s1")!.brief?.status !== "running");
		assert.equal(store.get("s1")!.brief?.file, "old.html");
		assert.equal(store.get("s1")!.brief?.stale, true);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("runner: press opens the latest brief however old, also while a new one is written; the new one replaces it", async () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), "deckard-brief-"));
	try {
		const store = new SessionStore();
		store.apply({ session_id: "s1", hook_event_name: "SessionStart", cwd: dir });
		const old = path.join(dir, "s1-1.html");
		writeFileSync(old, "<html></html>");
		store.setBrief("s1", { status: "ready", startedAt: 1, finishedAt: 2, file: old, seen: true, stale: true });
		const opened: string[] = [];
		const { spawn } = fakeClaude("<html><body>new</body></html>");
		const runner = new BriefRunner({ store, log: () => {}, open: async (f) => void opened.push(f), spawn, dir });

		assert.equal(await runner.request(store.get("s1")!), "opened"); // stale, read: still opens
		assert.equal(await runner.request(store.get("s1")!, true), "started");
		assert.equal(store.get("s1")!.brief?.status, "running");
		assert.equal(await runner.request(store.get("s1")!), "opened"); // the old one, while writing
		assert.deepEqual(opened, [old, old]);
		assert.equal(store.get("s1")!.brief?.seen, false); // opening the old one does not mark the new one read

		await until(() => store.get("s1")!.brief?.status === "ready");
		assert.notEqual(store.get("s1")!.brief?.file, old);
		assert.equal(existsSync(old), false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("runner: a deleted brief file is written again on press", async () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), "deckard-brief-"));
	try {
		const store = new SessionStore();
		store.apply({ session_id: "s1", hook_event_name: "SessionStart", cwd: dir });
		store.setBrief("s1", { status: "ready", startedAt: 1, finishedAt: 2, file: path.join(dir, "gone.html"), seen: true });
		const { spawn } = fakeClaude("<html></html>");
		const runner = new BriefRunner({ store, log: () => {}, open: async () => {}, spawn, dir });
		assert.equal(await runner.request(store.get("s1")!), "started");
		await until(() => store.get("s1")!.brief?.status === "ready");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("pruneBriefs: keeps live sessions' briefs and recent files, deletes day-old orphans", async () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), "deckard-brief-"));
	try {
		const day = 86_400_000;
		const now = Date.now();
		const mk = (name: string, ageMs: number) => {
			const f = path.join(dir, name);
			writeFileSync(f, "x");
			utimesSync(f, new Date(now - ageMs), new Date(now - ageMs));
			return f;
		};
		const live = mk("live.html", 30 * day);
		const recent = mk("recent.html", 2 * 3_600_000);
		const orphan = mk("orphan.html", 2 * day);
		const other = mk("notes.txt", 30 * day);
		assert.equal(await pruneBriefs([live], dir, now), 1);
		assert.deepEqual([live, recent, orphan, other].map((f) => existsSync(f)), [true, true, false, true]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
