// Generates the logo files from src/logo.ts: the README lockup, the plugin's icons for Stream Deck's action list,
// the default key images, and the marketplace PNGs (rendered with headless Edge or Chrome, if one is installed).
// Run with `npm run logo`; the outputs are committed.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { eye, logoLockup, logoTile, CYAN } = await import(pathToFileURL(join(root, "src/logo.ts")).href);

const write = (rel, content) => {
	const path = join(root, rel);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
	console.log("wrote", rel);
};
const doc = (size, body, view = 512) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${view} ${view}">${body}</svg>\n`;

// README and docs.
write("docs/logo.svg", logoLockup() + "\n");
write("docs/logo-mark.svg", doc(512, eye(256, 256, 512, { id: "m", rich: true })));

// Stream Deck's action list and category: monochrome white on transparent, per the manifest rules.
// Drawn at their pixel size, so the eye can thicken its lines and simplify for the few pixels it has.
const mono = (size) => doc(size, eye(size / 2, size / 2, size, { mono: "#FFFFFF", arcs: false }), size);
write("dev.deckard.sdPlugin/imgs/plugin/category-icon.svg", mono(28));
write("dev.deckard.sdPlugin/imgs/actions/inbox/icon.svg", mono(20));
// A session slot: a key with cut corners and a status strip.
write(
	"dev.deckard.sdPlugin/imgs/actions/slot/icon.svg",
	doc(20, `<path d="M8 2 H22 V16 L16 22 H2 V8 Z" fill="none" stroke="#FFFFFF" stroke-width="2.4"/><path d="M8 2 H22 V6 H4 Z" fill="#FFFFFF"/><path d="M7 15 H17" stroke="#FFFFFF" stroke-width="2.4"/>`, 24),
);

// Default key images, shown before the plugin draws (and in multi-actions).
const keyBase = `<rect width="144" height="144" fill="#090d12"/><path d="M15 2 H142 V128 L128 142 H2 V15 Z" fill="none" stroke="${CYAN}" stroke-width="2"/>`;
write("dev.deckard.sdPlugin/imgs/actions/inbox/key.svg", doc(144, keyBase + eye(72, 72, 124, { id: "k", iris: CYAN, core: "#e6fdff" }), 144));
write("dev.deckard.sdPlugin/imgs/actions/slot/key.svg", doc(144, keyBase.replace(CYAN, "#3a4a5c") + eye(72, 72, 112, { id: "k", opacity: 0.13, glow: false, iris: CYAN, core: CYAN }), 144));

// Marketplace icon (PNG only, 256 and 512): the eye and wordmark on a dark tile, as in the artwork's app icon.
const tile = logoTile();
write("docs/icon.svg", doc(512, tile));

const browsers = [
	"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
	"C:/Program Files/Microsoft/Edge/Application/msedge.exe",
	"C:/Program Files/Google/Chrome/Application/chrome.exe",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
];
const browser = browsers.find((b) => existsSync(b));
if (!browser) {
	console.warn("No Edge or Chrome found: skipped the marketplace PNGs.");
} else {
	const tmp = mkdtempSync(join(tmpdir(), "deckard-logo-"));
	try {
		for (const [size, name] of [
			[256, "marketplace.png"],
			[512, "marketplace@2x.png"],
		]) {
			const html = join(tmp, `${size}.html`);
			writeFileSync(html, `<html><body style="margin:0;background:transparent">${doc(size, tile)}</body></html>`);
			const out = join(tmp, name);
			execFileSync(browser, ["--headless=new", `--user-data-dir=${join(tmp, "profile")}`, "--disable-gpu", "--hide-scrollbars", "--default-background-color=00000000", `--window-size=${size},${size}`, `--screenshot=${out}`, pathToFileURL(html).href], { stdio: "ignore" });
			// On Windows the browser's launcher can return before the screenshot is written: wait for it.
			const until = Date.now() + 20_000;
			while (!existsSync(out) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300); // let the write finish
			if (!existsSync(out)) throw new Error(`the browser did not write ${name}`);
			copyFileSync(out, join(root, "dev.deckard.sdPlugin/imgs/plugin", name));
			console.log("wrote", `dev.deckard.sdPlugin/imgs/plugin/${name}`);
		}
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}
