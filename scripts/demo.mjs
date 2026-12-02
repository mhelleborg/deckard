// Loads demo sessions into the running plugin, including open prompts, for checking every view on the deck or in
// the simulator (http://127.0.0.1:47800). Prompts stay open while this script runs; Ctrl-C ends the demo.
// Usage: node scripts/demo.mjs [many|clear]   ("many" adds enough sessions to trigger project folders)
const base = process.env.DECKARD_URL ?? "http://127.0.0.1:47800";
const headers = { "content-type": "application/json", "x-deckard": "1" };
const ids = [];

async function event(session_id, hook_event_name, cwd, extra = {}) {
	ids.push(session_id);
	const res = await fetch(`${base}/event`, { method: "POST", headers, body: JSON.stringify({ session_id, hook_event_name, cwd, ...extra }) });
	if (!res.ok) throw new Error(`${session_id}: HTTP ${res.status}`);
}

/** Opens a prompt; the request is held until answered (the answer is printed) or the demo ends. */
function prompt(session_id, cwd, tool_name, tool_input, permission_suggestions = []) {
	ids.push(session_id);
	fetch(`${base}/prompt`, { method: "POST", headers, body: JSON.stringify({ session_id, hook_event_name: "PermissionRequest", cwd, tool_name, tool_input, permission_suggestions }) })
		.then((r) => r.json())
		.then((r) => console.log(`${session_id} answered:`, JSON.stringify(r.decision)))
		.catch(() => {});
}

if (process.argv[2] === "clear") {
	const { sessions } = await (await fetch(`${base}/state`)).json();
	for (const s of sessions.filter((x) => x.id.startsWith("demo-"))) await event(s.id, "SessionEnd");
	console.log("Demo cleared.");
	process.exit(0);
}

await event("demo-api", "UserPromptSubmit", "X:/git/api", { prompt: "Add pagination to the orders endpoint" });
prompt("demo-api", "X:/git/api", "Bash", { command: "npm run migrate -- --env staging", description: "Run migrations" }, [
	{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "npm run migrate:*" }], behavior: "allow", destination: "localSettings" },
]);
await event("demo-web", "UserPromptSubmit", "X:/git/web/.claude/worktrees/dark-mode", { prompt: "Implement dark mode toggle" });
prompt("demo-web", "X:/git/web/.claude/worktrees/dark-mode", "AskUserQuestion", {
	questions: [
		{
			question: "Where should the dark mode toggle live?",
			header: "Placement",
			multiSelect: false,
			options: [
				{ label: "Header", description: "Always visible, next to the avatar" },
				{ label: "Settings page", description: "Less clutter, one more click" },
				{ label: "Both" },
			],
		},
		{
			question: "Which themes should ship in the first release?",
			header: "Themes",
			multiSelect: true,
			options: [{ label: "Dark" }, { label: "High contrast" }, { label: "Sepia", description: "For long reading" }],
		},
	],
});
await event("demo-infra", "UserPromptSubmit", "X:/git/infra", { prompt: "Bump the Terraform AWS provider" });
await event("demo-docs", "UserPromptSubmit", "X:/git/docs", { prompt: "Fix broken links in the guides" });
await event("demo-docs", "Stop", "X:/git/docs");
await event("demo-mobile", "SessionStart", "X:/git/mobile");

if (process.argv[2] === "many") {
	for (let i = 1; i <= 12; i++) await event(`demo-web-${i}`, i % 3 ? "UserPromptSubmit" : "Stop", `X:/git/web/.claude/worktrees/task-${i}`, { prompt: `Task ${i}` });
}

console.log("Demo loaded. Open http://127.0.0.1:47800 or look at the deck. Ctrl-C to clear.");
const clear = async () => {
	for (const id of new Set(ids)) await fetch(`${base}/event`, { method: "POST", headers, body: JSON.stringify({ session_id: id, hook_event_name: "SessionEnd" }) }).catch(() => {});
	process.exit(0);
};
process.on("SIGINT", clear);
process.on("SIGTERM", clear);
setInterval(() => {}, 1 << 30);
