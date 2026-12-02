#!/usr/bin/env node
// Claude Code hook for Deckard (Stream Deck). Reads the hook payload on stdin and forwards it to the plugin.
//
// - PermissionRequest: holds the request open until the deck answers (or the screen does, or the plugin goes away),
//   then prints the decision. The on-screen dialog is shown at the same time; whichever answers first wins.
// - Everything else: fire and forget.
//
// Never blocks or fails the agent: if the plugin is not running, it exits 0 at once with no output.
// Env: DECKARD_URL (default http://127.0.0.1:47800), DECKARD_HOOK=off to do nothing
import { createHash } from "node:crypto";

const base = process.env.DECKARD_URL ?? "http://127.0.0.1:47800";
const headers = { "content-type": "application/json", "x-deckard": "1" };

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => main().finally(() => process.exit(0)));
// Brief forks run with DECKARD_HOOK=off: they are not sessions the deck should show.
if (process.env.DECKARD_HOOK === "off") process.exit(0);

async function main() {
	let p;
	try {
		p = JSON.parse(input);
	} catch {
		return;
	}
	const common = {
		session_id: p.session_id,
		hook_event_name: p.hook_event_name,
		cwd: p.cwd,
		transcript_path: p.transcript_path,
		pid: process.ppid,
	};

	try {
		if (p.hook_event_name === "PermissionRequest") {
			const res = await fetch(`${base}/prompt`, {
				method: "POST",
				headers,
				body: JSON.stringify({ ...common, tool_name: p.tool_name, tool_input: p.tool_input, permission_suggestions: p.permission_suggestions }),
				signal: AbortSignal.timeout(590_000),
			});
			const { decision } = await res.json();
			if (decision) {
				process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } }));
			}
			return;
		}

		const body = {
			...common,
			message: p.message,
			notification_type: p.notification_type,
			tool_name: p.tool_name,
			agent_id: p.agent_id,
			agent_type: p.agent_type,
			source: p.source,
			trigger: p.trigger,
		};
		if (p.hook_event_name === "PostToolUse" || p.hook_event_name === "PreToolUse") body.tool_digest = digest(p.tool_input);
		if (p.hook_event_name === "PreToolUse") body.tool_summary = summary(p.tool_input);
		if (p.hook_event_name === "UserPromptSubmit" && typeof p.prompt === "string") body.prompt = p.prompt.slice(0, 200);
		await fetch(`${base}/event`, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(1500) });
	} catch {
		// Deck not running, or it went away: leave everything to the screen.
	}
}

// One line on what a tool call does, for the deck's session menu.
function summary(input) {
	if (!input || typeof input !== "object") return undefined;
	for (const k of ["description", "command", "file_path", "notebook_path", "pattern", "url", "query", "prompt", "path"]) {
		if (typeof input[k] === "string" && input[k].trim()) return input[k].replace(/\s+/g, " ").trim().slice(0, 160);
	}
	return undefined;
}

// Must match digestToolInput in src/sessions.ts.
function digest(input) {
	const { answers: _a, ...rest } = input ?? {};
	return createHash("sha1").update(stable(rest)).digest("hex").slice(0, 16);
}

function stable(v) {
	if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
	if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
	return JSON.stringify(v) ?? "null";
}
