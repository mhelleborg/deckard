import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

/** What the Claude desktop app knows about a Claude Code session it hosts. */
export type DesktopSession = { desktopId: string; title?: string; archived: boolean };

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
				const entry: DesktopSession = { desktopId: rec.sessionId, title: rec.title || undefined, archived: !!rec.isArchived };
				for (const cli of [rec.cliSessionId, rec.lastAssistantCliSessionId]) if (typeof cli === "string") this.#byCli.set(cli, entry);
			} catch {
				// Unreadable or half-written record: try again next scan.
			}
		}
	}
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
