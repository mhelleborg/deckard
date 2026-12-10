import streamDeck, { DeviceType, type Device } from "@elgato/streamdeck";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { open, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Inbox } from "./actions/inbox.js";
import { BriefRunner, pruneBriefs } from "./brief.js";
import { launchesInWindowsTerminal, launchSession, ProjectCatalog, resumeSession } from "./catalog.js";
import { SessionSlot } from "./actions/session-slot.js";
import { DeckManager, PROFILE } from "./deck.js";
import { DesktopSessions } from "./desktop.js";
import { type PastSession, SessionHistory } from "./history.js";
import { pruneDiffs, removeDiffDir, writeDiffPage } from "./diff.js";
import { DEFAULT_PORT, startServer } from "./server.js";
import { type Session, SessionStore } from "./sessions.js";
import { type ContextScanner, updateScanner } from "./transcript.js";
import { canEnd } from "./view.js";
import { interpretChain, WinHelper } from "./winhelper.js";

streamDeck.logger.setLevel("info");
const log = (msg: string) => streamDeck.logger.info(msg);

const STATE_FILE = path.join(os.homedir(), ".deckard", "state.json");

const store = new SessionStore();
const desktop = new DesktopSessions();
const win = new WinHelper(log);
const briefs = new BriefRunner({ store, log, open: (file) => win.openFile(file) });
const catalog = new ProjectCatalog(log);
const history = new SessionHistory(log);

const decks = new DeckManager({
	store,
	log,
	focus: focusSession,
	switchProfile: async (deviceId, profile) => {
		if (deviceId === "virtual") return;
		await streamDeck.profiles.switchToProfile(deviceId, profile);
	},
	brief: (session, force) => briefs.request(session, force),
	diff: async (session) => {
		await win.openFile(await writeDiffPage(session));
		return true;
	},
	projects: () => catalog.list(),
	refreshProjects: () => void catalog.refresh().then(() => decks.renderAll()),
	launch: async (project) => {
		await toTerminalWindow();
		return launchSession(project, catalog.config, log);
	},
	history: () => history.list(),
	refreshHistory: () => void history.refresh().then(() => decks.renderAll()),
	resume: resumePast,
	end: endSession,
});

// A simulated panel, always available in the browser simulator.
for (let i = 0; i < 15; i++) decks.attachSlot("virtual", { columns: 5, rows: 3 }, i, `virtual-${i}`, { setImage() {} });

streamDeck.actions.registerAction(new SessionSlot(decks));
streamDeck.actions.registerAction(new Inbox(decks));

restoreState();
store.on("change", debounce(saveState, 1000));

const port = Number(process.env.DECKARD_PORT) || DEFAULT_PORT;
startServer(store, decks, { enrich, log }, port);

win.warmUp();
decks.start();
setInterval(pruneDeadSessions, 15_000).unref();
setInterval(watchTranscripts, 1000).unref();
setInterval(() => void readTranscriptInfo(), 5000).unref();
setInterval(() => void readTurnSummaries(), 5000).unref();
void catalog.refresh().then(() => decks.renderAll());
setInterval(() => void catalog.refresh(), 5 * 60_000).unref();
void history.refresh().then(() => decks.renderAll());
setInterval(() => void history.refresh(), 5 * 60_000).unref();
setInterval(() => void briefs.refreshStale(), 5000).unref();
// Cleanup of old briefs: at start and every hour.
const cleanBriefs = () =>
	void pruneBriefs(store.list().flatMap((s) => (s.brief?.file ? [s.brief.file] : []))).then((n) => n && log(`brief: cleaned up ${n} old brief(s)`));
cleanBriefs();
setInterval(cleanBriefs, 3_600_000).unref();
// Diff pages are throwaway: expire after 10 minutes, and go with the plugin.
void pruneDiffs();
setInterval(() => void pruneDiffs(), 5 * 60_000).unref();
process.on("exit", removeDiffDir);
process.on("exit", () => briefs.stopAll());

/** Learn which process and window a session lives in, and whether the desktop app hosts it. */
async function enrich(ev: { pid?: number; hook_event_name: string }, s: Session): Promise<void> {
	const tasks: Promise<void>[] = [];
	// agentName is newer than agentPid: sessions restored from an older state file learn it on their next event.
	if ((!s.agentPid || s.agentName === undefined) && ev.pid && win.available) {
		tasks.push(
			win.chain(ev.pid).then((chain) => {
				const info = interpretChain(chain);
				store.update(s.id, { ...info, agentName: info.agentName ?? "" });
			}),
		);
	}
	const refreshTitle = ev.hook_event_name === "Stop" || ev.hook_event_name === "UserPromptSubmit";
	tasks.push(
		desktop.lookup(s.id, refreshTitle).then((d) => {
			if (!d) return;
			store.update(s.id, { desktopId: d.desktopId, title: d.title });
			if (d.summary) store.setTurnSummary(s.id, d.summary);
		}),
	);
	await Promise.all(tasks);
}

/** Bring a session to the front: the desktop app via its deep link, anything else via its window. */
async function focusSession(s: Session): Promise<boolean> {
	if (!win.available) return false;
	try {
		if (s.desktopId) {
			await win.open(`claude://code/continue?session=${encodeURIComponent(s.desktopId)}`);
			if (s.hwnd) await win.focus(s.hwnd).catch(() => false);
			return true;
		}
		// Windows Terminal: the tab of this session (and the right window, as all its windows share one process).
		if (s.agentPid) {
			const r = await win.focusTab(s.agentPid).catch((e) => (log(`focusTab failed for ${s.id}: ${e}`), undefined));
			if (r?.ok) {
				if (!r.tab) log(`focus: tab of ${s.id} not found, focused its window`);
				return true;
			}
		}
		if (s.hwnd && (await win.focus(s.hwnd))) return true;
		if (s.agentPid) {
			const info = interpretChain(await win.chain(s.agentPid));
			store.update(s.id, info);
			if (info.hwnd) return await win.focus(info.hwnd);
		}
	} catch (e) {
		log(`focus failed for ${s.id}: ${e}`);
	}
	return false;
}

/** Resume a past session: in the desktop app if it hosts it (and it is not archived), else `claude --resume` in a terminal. */
async function resumePast(past: PastSession): Promise<boolean> {
	const d = await desktop.lookup(past.id).catch(() => undefined);
	if (d && !d.archived && win.available) {
		await win.open(`claude://code/continue?session=${encodeURIComponent(d.desktopId)}`);
		log(`resumed ${past.id} in the desktop app`);
		return true;
	}
	await toTerminalWindow();
	return resumeSession(past, catalog.config, log);
}

/**
 * Before a launch opens a Windows Terminal tab: bring up the window of the terminal session used most recently.
 * `wt -w 0` puts the tab in the most recently used window, so new sessions join the others instead of landing in
 * whichever window had focus last. All Windows Terminal windows share one process, so the window comes from the
 * session's console, not from its process chain.
 */
async function toTerminalWindow(): Promise<void> {
	if (!win.available || !launchesInWindowsTerminal(catalog.config)) return;
	const recent = store
		.list()
		.filter((s) => s.agentPid && !s.desktopId)
		.sort((a, b) => b.updatedAt - a.updatedAt);
	for (const s of recent.slice(0, 3)) {
		const w = await win.consoleWindow(s.agentPid!).catch(() => undefined);
		if (w?.terminal) {
			await win.focus(w.hwnd).catch(() => false);
			return;
		}
	}
}

/** End a terminal session from the deck: close its tab (when it has one to itself) and stop Claude Code. */
async function endSession(s: Session): Promise<boolean> {
	if (!win.available || !canEnd(s)) return false;
	try {
		const r = await win.endSession(s.agentPid!);
		log(`ended ${s.id}${r.closed ? ` and closed its ${r.closed}` : ""}`);
		store.remove(s.id);
		return true;
	} catch (e) {
		log(`end failed for ${s.id}: ${e}`);
		return false;
	}
}

/** Remove sessions whose Claude Code process has gone (closed terminal, crashed) without a SessionEnd. */
async function pruneDeadSessions(): Promise<void> {
	const withPid = store.list().filter((s) => s.agentPid);
	if (withPid.length === 0 || !win.available) return;
	try {
		const alive = await win.alive(withPid.map((s) => s.agentPid!));
		for (const s of withPid) if (!alive.has(s.agentPid!)) store.remove(s.id);
	} catch (e) {
		log(`prune failed: ${e}`);
	}
}

/**
 * A prompt answered on screen leaves its hook waiting (Claude Code ignores its late answer), and no event fires for
 * a denial. The transcript does move on, though: once a new user/assistant entry appears after the prompt opened,
 * the deck drops it and releases the hook.
 */
const transcriptMarks = new Map<string, number>();
async function watchTranscripts(): Promise<void> {
	for (const s of store.list()) {
		if (!s.transcriptPath) continue;
		for (const p of s.prompts) {
			try {
				const { size } = await stat(s.transcriptPath);
				const mark = transcriptMarks.get(p.id);
				if (mark === undefined) {
					transcriptMarks.set(p.id, size);
					continue;
				}
				if (size <= mark) continue;
				transcriptMarks.set(p.id, size);
				if (await appendedConversation(s.transcriptPath, mark, size)) {
					log(`prompt ${p.id} resolved on screen`);
					store.cancelPrompt(p.id);
				}
			} catch {
				// Transcript missing (persistence off): rely on hook events only.
			}
		}
	}
	for (const id of transcriptMarks.keys()) if (!store.list().some((s) => s.prompts.some((p) => p.id === id))) transcriptMarks.delete(id);
}

/**
 * Between hook events, the transcript tells whether a session is still alive (a long reply writes to it) and how full
 * its context window is. Read only when it has changed.
 */
const transcriptSeen = new Map<string, { file: string; mtime: number; scanner: ContextScanner }>();
async function readTranscriptInfo(): Promise<void> {
	const live = new Set<string>();
	for (const s of store.list()) {
		if (!s.transcriptPath) continue;
		live.add(s.id);
		try {
			const { mtimeMs } = await stat(s.transcriptPath);
			const seen = transcriptSeen.get(s.id);
			if (seen?.file === s.transcriptPath && seen.mtime === mtimeMs) continue;
			// Only what was appended since the last read is parsed.
			const scanner = await updateScanner(s.transcriptPath, seen?.file === s.transcriptPath ? seen.scanner : undefined);
			transcriptSeen.set(s.id, { file: s.transcriptPath, mtime: mtimeMs, scanner });
			store.setTranscriptInfo(s.id, { transcriptAt: Math.round(mtimeMs), context: scanner.result() });
		} catch {
			// No transcript (persistence off) or unreadable right now.
		}
	}
	for (const id of transcriptSeen.keys()) if (!live.has(id)) transcriptSeen.delete(id);
}

/**
 * The desktop app writes a one-line summary of each turn a few seconds after it ends. Look for it while a desktop
 * session's turn has just ended (the scan only re-reads records that changed).
 */
async function readTurnSummaries(): Promise<void> {
	const now = Date.now();
	const due = store.list().filter((s) => s.desktopId && (s.status === "done" || s.status === "idle") && s.turnEndedAt && now - s.turnEndedAt < 10 * 60_000);
	if (due.length === 0) return;
	for (const s of due) {
		const d = await desktop.lookup(s.id, true).catch(() => undefined);
		if (d?.summary) store.setTurnSummary(s.id, d.summary);
	}
}

async function appendedConversation(file: string, from: number, to: number): Promise<boolean> {
	const fh = await open(file, "r");
	try {
		const len = Math.min(to - from, 1_000_000);
		const buf = Buffer.alloc(len);
		await fh.read(buf, 0, len, from);
		return /"type"\s*:\s*"(user|assistant)"/.test(buf.toString("utf8"));
	} finally {
		await fh.close();
	}
}

function restoreState(): void {
	try {
		const data = JSON.parse(readFileSync(STATE_FILE, "utf8"));
		if (Array.isArray(data.sessions)) store.restore(data.sessions);
		store.restoreUsage(data.usage);
	} catch {
		// No saved state yet.
	}
}

function saveState(): void {
	try {
		mkdirSync(path.dirname(STATE_FILE), { recursive: true });
		writeFileSync(STATE_FILE, JSON.stringify({ sessions: store.snapshot(), usage: store.usage }, null, 1));
	} catch (e) {
		log(`save failed: ${e}`);
	}
}

function debounce(fn: () => void, ms: number): () => void {
	let t: NodeJS.Timeout | undefined;
	return () => {
		clearTimeout(t);
		t = setTimeout(fn, ms);
	};
}

/** Optional: show the Deckard panel on 5x3 decks when the plugin starts (DECKARD_AUTOSWITCH=1). */
async function showDeckard(device: Device): Promise<void> {
	if (process.env.DECKARD_AUTOSWITCH !== "1" || device.type !== DeviceType.StreamDeck || !device.isConnected) return;
	await streamDeck.profiles.switchToProfile(device.id, PROFILE).catch((e) => log(`switch failed: ${e}`));
}

streamDeck.devices.onDeviceDidConnect((ev) => {
	const device = streamDeck.devices.getDeviceById(ev.device.id);
	if (device) void showDeckard(device);
});

await streamDeck.connect();
streamDeck.devices.forEach((device) => void showDeckard(device));
