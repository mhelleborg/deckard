import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { briefArgs, BriefRunner, extractHtml, parseResult } from "../src/brief.js";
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
	assert.equal(parseResult('noise\n{"type":"result","result":"<html></html>","is_error":false}\n'), "<html></html>");
	assert.throws(() => parseResult('{"is_error":true,"subtype":"error_max_turns"}'), /error_max_turns/);
	assert.throws(() => parseResult(""));
});

test("briefArgs: a read-only, unsaved fork of the session", () => {
	const args = briefArgs("abc");
	for (const flag of ["-p", "--fork-session", "--no-session-persistence", "--strict-mcp-config"]) assert.ok(args.includes(flag), flag);
	assert.equal(args[args.indexOf("--resume") + 1], "abc");
	assert.equal(args[args.indexOf("--permission-mode") + 1], "dontAsk");
	assert.ok(!args.some((a) => /Edit|Write/.test(a)));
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
