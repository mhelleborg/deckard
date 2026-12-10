import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import type { TurnSummary } from "./sessions.js";

/**
 * What the Claude desktop app knows about a Claude Code session it hosts. `summary`: the app's own one-line summary
 * of the latest turn (postTurnSummary), when it is for the session's latest reply.
 */
export type DesktopSession = { desktopId: string; title?: string; archived: boolean; summary?: TurnSummary };

const ROOT = path.join(process.env.APPDATA ?? "", "Claude", "claude-code-sessions");
const RESCAN_MS = 5000;

/**
 * Maps Claude Code (CLI) session ids to Claude desktop app sessions, by reading the desktop app's session records
 * (%APPDATA%/Claude/claude-code-sessions/<account>/<org>/local_*.json, which carry cliSessionId and title).
 */
export class DesktopSessions {
	readonly #byCli = new Map<string, DesktopSession>();
	readonly #mtimes = new Map<string, number>();
	#lastScan = 0;
	#scanning: Promise<void> | undefined;

	/** Look up a CLI session; rescans (throttled) when it is unknown or `refresh` is set. */
	async lookup(cliSessionId: string, refresh = false): Promise<DesktopSession | undefined> {
		if ((refresh || !this.#byCli.has(cliSessionId)) && Date.now() - this.#lastScan > RESCAN_MS) await this.scan();
		return this.#byCli.get(cliSessionId);
	}

	scan(): Promise<void> {
		this.#scanning ??= this.#scan().finally(() => {
			this.#scanning = undefined;
			this.#lastScan = Date.now();
		});
		return this.#scanning;
	}

	async #scan(): Promise<void> {
		for (const file of await listRecords()) {
			try {
				const { mtimeMs } = await stat(file);
				if (this.#mtimes.get(file) === mtimeMs) continue;
				this.#mtimes.set(file, mtimeMs);
				const rec = JSON.parse(await readFile(file, "utf8"));
				if (typeof rec.sessionId !== "string") continue;
				const entry: DesktopSession = { desktopId: rec.sessionId, title: rec.title || undefined, archived: !!rec.isArchived, summary: turnSummary(rec) };
				for (const cli of [rec.cliSessionId, rec.lastAssistantCliSessionId]) if (typeof cli === "string") this.#byCli.set(cli, entry);
			} catch {
				// Unreadable or half-written record: try again next scan.
			}
		}
	}
}

/** The record's turn summary, if it describes the latest reply (an older one would be about an earlier turn). */
export function turnSummary(rec: Record<string, unknown>): TurnSummary | undefined {
	const sum = rec.postTurnSummary as Record<string, unknown> | undefined;
	if (!sum || typeof sum !== "object") return undefined;
	const uuid = typeof sum.summarizes_uuid === "string" ? sum.summarizes_uuid : rec.postTurnSummaryFor;
	const detail = typeof sum.status_detail === "string" ? sum.status_detail.trim() : "";
	if (typeof uuid !== "string" || !detail || (typeof rec.lastAssistantUuid === "string" && rec.lastAssistantUuid !== uuid)) return undefined;
	const category = typeof sum.status_category === "string" ? sum.status_category : undefined;
	const needsAction = typeof sum.needs_action === "string" && sum.needs_action.trim() ? sum.needs_action.trim() : undefined;
	return { uuid, detail, category, needsAction };
}

async function listRecords(): Promise<string[]> {
	const out: string[] = [];
	const walk = async (dir: string, depth: number) => {
		let entries;
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const e of entries) {
			const full = path.join(dir, e.name);
			if (e.isDirectory() && depth < 2) await walk(full, depth + 1);
			else if (e.isFile() && e.name.startsWith("local_") && e.name.endsWith(".json")) out.push(full);
		}
	};
	await walk(ROOT, 0);
	return out;
}
