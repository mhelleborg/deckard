import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export type ProcInfo = { pid: number; name: string; hwnd: number; title: string };

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "win-helper.ps1");
const TIMEOUT_MS = 8000;

/** Client for scripts/win-helper.ps1, a long-running PowerShell process doing Win32 calls (process tree, focus). */
export class WinHelper {
	#proc: ChildProcessWithoutNullStreams | undefined;
	#nextId = 1;
	readonly #pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

	constructor(private readonly log: (msg: string) => void = () => {}) {}

	get available(): boolean {
		return process.platform === "win32";
	}

	/** Ancestors of pid, starting with pid itself. */
	async chain(pid: number): Promise<ProcInfo[]> {
		const r = await this.#call<ProcInfo[] | ProcInfo>({ op: "chain", pid });
		return Array.isArray(r) ? r : r ? [r] : [];
	}

	async focus(hwnd: number): Promise<boolean> {
		return !!(await this.#call<{ ok: boolean }>({ op: "focus", hwnd }))?.ok;
	}

	/**
	 * Focus the window of pid's console and, in Windows Terminal, select its tab. ok: the window came to the front;
	 * tab: the tab was found too. Not ok when pid has no terminal-hosted console (classic console, editor, app).
	 */
	async focusTab(pid: number): Promise<{ ok: boolean; tab: boolean }> {
		const r = await this.#call<{ ok: boolean; tab: boolean }>({ op: "focusTab", pid });
		return { ok: !!r?.ok, tab: !!r?.tab };
	}

	async alive(pids: number[]): Promise<Set<number>> {
		if (pids.length === 0) return new Set();
		const r = await this.#call<number[] | number>({ op: "alive", pids });
		return new Set(Array.isArray(r) ? r : r ? [r] : []);
	}

	async open(url: string): Promise<void> {
		await this.#call({ op: "open", url });
	}

	/** Open a brief (an .html file in ~/.deckard/briefs) with the default browser. */
	async openFile(file: string): Promise<void> {
		await this.#call({ op: "openFile", path: file });
	}

	/** Start the helper now so the first real call is fast. */
	warmUp(): void {
		if (this.available) this.#call({ op: "ping" }).catch(() => {});
	}

	dispose(): void {
		this.#proc?.kill();
	}

	#call<T>(req: Record<string, unknown>): Promise<T> {
		if (!this.available) return Promise.reject(new Error("win-helper is Windows only"));
		const proc = this.#ensure();
		const id = this.#nextId++;
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.#pending.delete(id);
				reject(new Error(`win-helper ${req.op} timed out`));
			}, TIMEOUT_MS);
			this.#pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
			proc.stdin.write(JSON.stringify({ ...req, id }) + "\n");
		});
	}

	#ensure(): ChildProcessWithoutNullStreams {
		if (this.#proc && this.#proc.exitCode === null && !this.#proc.killed) return this.#proc;
		const proc = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT], {
			windowsHide: true,
		});
		createInterface({ input: proc.stdout }).on("line", (line) => {
			let msg: { id: number; result?: unknown; error?: string };
			try {
				msg = JSON.parse(line);
			} catch {
				return;
			}
			const p = this.#pending.get(msg.id);
			if (!p) return;
			this.#pending.delete(msg.id);
			clearTimeout(p.timer);
			if (msg.error) p.reject(new Error(msg.error));
			else p.resolve(msg.result);
		});
		proc.stderr.on("data", (d) => this.log(`win-helper: ${String(d).trim()}`));
		proc.on("exit", (code) => {
			this.log(`win-helper exited (${code})`);
			for (const [id, p] of this.#pending) {
				clearTimeout(p.timer);
				p.reject(new Error("win-helper exited"));
				this.#pending.delete(id);
			}
		});
		this.#proc = proc;
		return proc;
	}
}

const SHELLS = new Set(["cmd", "bash", "sh", "pwsh", "powershell", "conhost", "node", "openconsole", "wsl", "zsh"]);

/** From a hook's parent chain: the Claude Code process, and the first window above it. */
export function interpretChain(chain: ProcInfo[]): { agentPid?: number; hwnd?: number; windowTitle?: string } {
	const agentIdx = chain.findIndex((p) => p.name.toLowerCase() === "claude");
	const start = agentIdx >= 0 ? agentIdx : chain.findIndex((p) => !SHELLS.has(p.name.toLowerCase()));
	const agent = start >= 0 ? chain[start] : undefined;
	const win = chain.slice(Math.max(0, start)).find((p) => p.hwnd);
	return { agentPid: agent?.pid, hwnd: win?.hwnd || undefined, windowTitle: win?.title || undefined };
}
