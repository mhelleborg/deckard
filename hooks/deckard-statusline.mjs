#!/usr/bin/env node
// Claude Code status line for Deckard. Claude Code runs it with the session's status JSON on stdin; it passes the
// account's plan usage (5-hour and weekly rate limits) and the session's cost and lines changed on to the plugin,
// and prints a status line.
//
//   "statusLine": { "type": "command", "command": "node X:/git/deckard/hooks/deckard-statusline.mjs" }
//
// To keep a status line of your own, put its command after the script: it gets the same input, and its output is
// printed instead of ours:
//
//   node X:/git/deckard/hooks/deckard-statusline.mjs -- npx ccstatusline
//
// Never fails: if the plugin is not running, it just prints the line.
// Env: DECKARD_URL (default http://127.0.0.1:47800), DECKARD_HOOK=off to skip sending
import { spawnSync } from "node:child_process";

const base = process.env.DECKARD_URL ?? "http://127.0.0.1:47800";

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => main().finally(() => process.exit(0)));

async function main() {
	let p = {};
	try {
		p = JSON.parse(input);
	} catch {
		// Not JSON: still print something.
	}
	const own = process.argv.indexOf("--");
	const next = own >= 0 ? process.argv.slice(own + 1) : process.argv.slice(2);
	try {
		if (next.length) {
			const r = spawnSync(next.join(" "), { input, shell: true, encoding: "utf8", timeout: 5000, windowsHide: true });
			process.stdout.write(r.stdout ?? "");
		} else {
			process.stdout.write(line(p));
		}
	} catch {
		// A broken status line command must not stop the usage from being sent.
	}
	if (process.env.DECKARD_HOOK === "off" || typeof p.session_id !== "string") return;
	try {
		await fetch(`${base}/usage`, {
			method: "POST",
			headers: { "content-type": "application/json", "x-deckard": "1" },
			body: JSON.stringify(usage(p)),
			signal: AbortSignal.timeout(800),
		});
	} catch {
		// Deck not running.
	}
}

function num(v) {
	return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function limit(w) {
	const pct = num(w?.used_percentage);
	return pct === undefined ? undefined : { pct, resets_at: num(w?.resets_at) };
}

/** What the plugin needs: plan usage (account-wide) and this session's cost and line counts. */
function usage(p) {
	return {
		session_id: p.session_id,
		five_hour: limit(p.rate_limits?.five_hour),
		seven_day: limit(p.rate_limits?.seven_day),
		cost: num(p.cost?.total_cost_usd),
		added: num(p.cost?.total_lines_added),
		removed: num(p.cost?.total_lines_removed),
	};
}

/** "Opus 5.5 · ctx 34% · 5h 41% · 7d 12%" */
function line(p) {
	const parts = [];
	if (typeof p.model?.display_name === "string") parts.push(p.model.display_name);
	const ctx = num(p.context_window?.used_percentage);
	if (ctx !== undefined) parts.push(`ctx ${Math.round(ctx)}%`);
	const five = num(p.rate_limits?.five_hour?.used_percentage);
	const week = num(p.rate_limits?.seven_day?.used_percentage);
	if (five !== undefined) parts.push(`5h ${Math.round(five)}%`);
	if (week !== undefined) parts.push(`7d ${Math.round(week)}%`);
	return parts.join(" · ");
}
