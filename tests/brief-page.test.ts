import assert from "node:assert/strict";
import { test } from "node:test";
import { BRIEF_SCHEMA, type BriefContent, inline, renderBriefPage } from "../src/brief-page.js";

const meta = { sessionId: "4c4bd635-f468", title: "Deck <integration>", project: "deckard", cwd: "X:\\git\\deckard", startedAt: 0, finishedAt: 48_000, costUsd: 0.42 };

function content(over: Partial<BriefContent> = {}): BriefContent {
	return {
		headline: "Briefs work; nothing committed.",
		status: "needs_you",
		needsYou: [{ kind: "decision", title: "Keep long press for the menu?", detail: "It used to focus.", options: ["Keep", "Revert"], recommendation: "Keep it." }],
		goal: { request: "Walk me through it", understanding: "An HTML brief.", deviations: [{ what: "Fork, not prompt", why: "Leaves the session alone." }] },
		done: [{ title: "Runner", why: "Writes briefs.", files: ["src/brief.ts"], evidence: [{ kind: "diff", label: "brief.ts", content: "--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new\n ctx" }] }],
		verification: { verified: [{ what: "Unit tests", how: "npm test", result: "pass" }], unverified: [{ what: "Physical deck", why: "Not looked at." }] },
		next: [{ step: "Commit", detail: "", blockedBy: "your OK" }],
		files: [{ path: "src/brief.ts", change: "added", summary: "runner" }],
		...over,
	};
}

test("brief page: every section, with stats and the meta footer", () => {
	const html = renderBriefPage(content(), meta);
	for (const id of ["needs", "goal", "done", "state", "next", "files"]) assert.match(html, new RegExp(`<section id="${id}"`));
	assert.match(html, /Deck &lt;integration&gt;/);
	assert.match(html, /<b>1\/1<\/b> checks pass/);
	assert.match(html, /in 48 s · \$0\.42/);
	assert.match(html, /Content-Security-Policy/);
});

test("brief page: model text is escaped; only code, bold and em survive", () => {
	assert.equal(inline("<script>x</script> `a<b>` **b** *c*"), "&lt;script&gt;x&lt;/script&gt; <code>a&lt;b&gt;</code> <strong>b</strong> <em>c</em>");
	const html = renderBriefPage(content({ headline: '<img src=x onerror="alert(1)">' }), meta);
	assert.doesNotMatch(html, /<img src=x/);
});

test("brief page: diffs are coloured line by line", () => {
	const html = renderBriefPage(content(), meta);
	assert.match(html, /<span class="ln dh">\+\+\+ b<\/span>/);
	assert.match(html, /<span class="ln dm">@@ -1 \+1 @@<\/span>/);
	assert.match(html, /<span class="ln dd">-old<\/span><span class="ln da">\+new<\/span><span class="ln "> ctx<\/span>/);
});

test("brief page: empty sections are left out, empty states are said plainly", () => {
	const html = renderBriefPage(content({ needsYou: [], next: [], files: [], done: [], verification: { verified: [], unverified: [] } }), meta);
	assert.doesNotMatch(html, /id="needs"|id="next"|id="files"|id="done"/);
	assert.match(html, /Nothing was verified in this session/);
});

test("schema: strict objects, every property required", () => {
	const walk = (s: Record<string, unknown>): void => {
		if (s.type === "object") {
			assert.equal(s.additionalProperties, false);
			assert.deepEqual(s.required, Object.keys(s.properties as object));
			for (const p of Object.values(s.properties as Record<string, Record<string, unknown>>)) walk(p);
		}
		if (s.type === "array") walk(s.items as Record<string, unknown>);
	};
	walk(BRIEF_SCHEMA as Record<string, unknown>);
});
