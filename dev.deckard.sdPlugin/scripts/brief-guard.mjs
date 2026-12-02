#!/usr/bin/env node
// PreToolUse hook for brief forks: keeps them read-only.
//
// A brief fork keeps the session's full tool list (so its request matches the session's prompt cache), which means
// edit tools are there; this hook denies every call except reading and a few read-only git commands. A hook's deny
// also wins over allow rules in the user's own settings, which --permission-mode dontAsk alone would not.
const READ_ONLY = new Set(["Read", "Grep", "Glob", "LS", "ToolSearch"]);
const GIT = /^\s*git\s+(?:-C\s+\S+\s+)?(?:diff|status|log|show|branch|rev-parse|ls-files)\b[^;&|<>`$()\n]*$/;

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
	let tool = "";
	let command = "";
	try {
		const p = JSON.parse(input);
		tool = String(p.tool_name ?? "");
		command = String(p.tool_input?.command ?? "");
	} catch {
		// Unreadable input: deny.
	}
	if (READ_ONLY.has(tool) || (tool === "Bash" && GIT.test(command))) process.exit(0);
	process.stdout.write(
		JSON.stringify({
			hookSpecificOutput: {
				hookEventName: "PreToolUse",
				permissionDecision: "deny",
				permissionDecisionReason: "This is a read-only brief fork: only Read, Grep, Glob and git diff/status/log/show are allowed.",
			},
		}),
	);
	process.exit(0);
});
