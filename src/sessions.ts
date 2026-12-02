import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { Brief } from "./brief.js";
import { projectOf } from "./project.js";

/** What a session is doing, as far as the deck is concerned. */
export type SessionStatus = "idle" | "working" | "waiting" | "done";

export type PromptOption = { label: string; description?: string };
export type PromptQuestion = { question: string; header?: string; options: PromptOption[]; multiSelect: boolean };

/** A permission dialog or AskUserQuestion that a PermissionRequest hook is holding open for the deck. */
export type Prompt = {
	id: string;
	kind: "permission" | "question";
	toolName: string;
	/** Short heading: tool name or question header. */
	title: string;
	/** Command, path or question text. */
	detail: string;
	questions: PromptQuestion[];
	/** Claude Code's permission_suggestions, as received. */
	suggestions: unknown[];
	/**
	 * The "always allow" choice offered on the deck: allow-rule and directory suggestions only. Mode switches
	 * (e.g. acceptEdits) are never applied from the deck.
	 */
	always?: { label: string; permissions: unknown[] };
	/** One-line explanation (Bash description, etc.). */
	summary?: string;
	toolInput: Record<string, unknown>;
	digest: string;
	createdAt: number;
};

export type Session = {
	id: string;
	cwd?: string;
	project: string;
	worktree?: string;
	/** Desktop app session title, when the session belongs to the Claude desktop app. */
	title?: string;
	/** Desktop app session id (local_...). */
	desktopId?: string;
	/** First prompt typed into the session, used as a label when there is no title. */
	firstPrompt?: string;
	status: SessionStatus;
	/** True when the session wants a human: a prompt, or a finished turn nobody has looked at yet. */
	attention: boolean;
	message?: string;
	firstSeen: number;
	updatedAt: number;
	/** Claude Code process, for liveness and window lookup. */
	agentPid?: number;
	/** Top-level window hosting the session (terminal, editor, desktop app). */
	hwnd?: number;
	windowTitle?: string;
	transcriptPath?: string;
	prompts: Prompt[];
	/** Walkthrough written by a fork of the session (see brief.ts). */
	brief?: Brief;
};

/** An event as sent by the hook script: the Claude Code hook payload, trimmed. */
export type AgentEvent = {
	session_id: string;
	hook_event_name: string;
	cwd?: string;
	message?: string;
	notification_type?: string;
	tool_name?: string;
	tool_input?: Record<string, unknown>;
	/** Digest of tool_input (PostToolUse), to match the prompt it resolves. */
	tool_digest?: string;
	permission_suggestions?: unknown[];
	transcript_path?: string;
	prompt?: string;
	/** Parent pid of the hook process. */
	pid?: number;
};

/** The decision returned to a PermissionRequest hook, or null to leave it to the screen. */
export type PromptDecision = {
	behavior: "allow" | "deny";
	updatedInput?: Record<string, unknown>;
	updatedPermissions?: unknown[];
	message?: string;
} | null;

type StoreEvents = { change: []; prompt: [Session, Prompt] };

/**
 * In-memory registry of agent sessions and their open prompts. Emits "change" whenever visible state changes.
 */
export class SessionStore extends EventEmitter<StoreEvents> {
	readonly #sessions = new Map<string, Session>();
	readonly #waiters = new Map<string, (d: PromptDecision) => void>();

	/** Apply a lifecycle event. Returns the session (undefined if it was removed or the event was ignored). */
	apply(ev: AgentEvent): Session | undefined {
		const id = ev.session_id;
		if (!id) return undefined;

		if (ev.hook_event_name === "SessionEnd") {
			this.remove(id);
			return undefined;
		}

		const s = this.#ensure(ev);
		switch (ev.hook_event_name) {
			case "SessionStart":
				if (s.status !== "working") s.status = "idle";
				break;
			case "UserPromptSubmit":
				// Skip machine messages (task notifications, command output): they start with a tag.
				if (!s.firstPrompt && ev.prompt && !ev.prompt.trimStart().startsWith("<")) s.firstPrompt = ev.prompt.replace(/\s+/g, " ").trim().slice(0, 80);
				this.#clearPrompts(s);
				s.status = "working";
				s.attention = false;
				s.message = undefined;
				break;
			case "PreToolUse":
			case "PostToolUse":
				if (ev.tool_digest) this.#clearPrompts(s, (p) => p.toolName === ev.tool_name && p.digest === ev.tool_digest);
				if (s.prompts.length === 0) {
					s.status = "working";
					s.attention = false;
					s.message = undefined;
				}
				break;
			case "Notification":
				if (ev.notification_type === "idle_prompt") break; // Stop already marked it done.
				if (ev.notification_type === "permission_prompt" && s.prompts.length > 0) break; // The deck already has it.
				s.status = "waiting";
				s.attention = true;
				s.message = ev.message;
				break;
			case "Stop":
				this.#clearPrompts(s);
				s.status = "done";
				s.attention = true;
				s.message = undefined;
				break;
			default:
				break;
		}
		this.emit("change");
		return s;
	}

	/**
	 * Register a prompt from a PermissionRequest hook. The returned promise settles when the deck answers, the prompt
	 * is resolved elsewhere (screen), or it is cancelled.
	 */
	addPrompt(ev: AgentEvent): { session: Session; prompt: Prompt; decision: Promise<PromptDecision> } {
		const s = this.#ensure(ev);
		const prompt = toPrompt(ev);
		s.prompts.push(prompt);
		s.status = "waiting";
		s.attention = true;
		s.message = undefined;
		const decision = new Promise<PromptDecision>((resolve) => this.#waiters.set(prompt.id, resolve));
		this.emit("prompt", s, prompt);
		this.emit("change");
		return { session: s, prompt, decision };
	}

	/** Answer a prompt from the deck. */
	answer(sessionId: string, promptId: string, decision: PromptDecision): boolean {
		const s = this.#sessions.get(sessionId);
		if (!s || !s.prompts.some((p) => p.id === promptId)) return false;
		this.#settle(promptId, decision);
		s.prompts = s.prompts.filter((p) => p.id !== promptId);
		if (s.prompts.length === 0) {
			s.status = decision?.behavior === "deny" ? "idle" : "working";
			s.attention = false;
		}
		this.emit("change");
		return true;
	}

	/** Drop a prompt without deciding (hook went away, or it was answered on screen). */
	cancelPrompt(promptId: string): void {
		for (const s of this.#sessions.values()) {
			if (!s.prompts.some((p) => p.id === promptId)) continue;
			this.#clearPrompts(s, (p) => p.id === promptId);
			if (s.prompts.length === 0 && s.status === "waiting") {
				s.status = "working";
				s.attention = false;
			}
			this.emit("change");
		}
	}

	/** Mark a session as seen by a human. */
	acknowledge(id: string): void {
		const s = this.#sessions.get(id);
		if (!s || !s.attention || s.prompts.length > 0) return;
		s.attention = false;
		if (s.status === "done") s.status = "idle";
		this.emit("change");
	}

	/** Attach process/window/desktop details learned outside the hook payload. */
	update(id: string, patch: Partial<Pick<Session, "agentPid" | "hwnd" | "windowTitle" | "title" | "desktopId">>): void {
		const s = this.#sessions.get(id);
		if (!s) return;
		let changed = false;
		for (const [k, v] of Object.entries(patch) as [keyof typeof patch, never][]) {
			if (v !== undefined && s[k] !== v) {
				s[k] = v;
				changed = true;
			}
		}
		if (changed) this.emit("change");
	}

	setBrief(id: string, brief: Brief | undefined): void {
		const s = this.#sessions.get(id);
		if (!s) return;
		s.brief = brief;
		this.emit("change");
	}

	remove(id: string): void {
		const s = this.#sessions.get(id);
		if (!s) return;
		this.#clearPrompts(s);
		this.#sessions.delete(id);
		this.emit("change");
	}

	/** Sessions in stable (first seen) order, so keys do not move when state changes. */
	list(): Session[] {
		return [...this.#sessions.values()].sort((a, b) => a.firstSeen - b.firstSeen);
	}

	get(id: string): Session | undefined {
		return this.#sessions.get(id);
	}

	counts(): { waiting: number; done: number; working: number; total: number; prompts: number; briefs: number } {
		let waiting = 0, done = 0, working = 0, prompts = 0, briefs = 0;
		for (const s of this.#sessions.values()) {
			if (s.status === "waiting") waiting++;
			else if (s.status === "done" && s.attention) done++;
			else if (s.status === "working") working++;
			prompts += s.prompts.length;
			if (s.brief?.status === "ready" && !s.brief.seen) briefs++;
		}
		return { waiting, done, working, total: this.#sessions.size, prompts, briefs };
	}

	/** Serializable state (open prompts are not persisted: their hooks do not survive a restart). */
	snapshot(): Session[] {
		return this.list().map((s) => ({ ...s, prompts: [] }));
	}

	restore(sessions: Session[]): void {
		for (const s of sessions) {
			if (!s?.id) continue;
			if (s.firstPrompt?.startsWith("<")) s.firstPrompt = undefined;
			this.#sessions.set(s.id, {
				...s,
				prompts: [],
				// A brief being written when we went down will never finish; a finished one stays.
				brief: s.brief?.status === "running" ? undefined : s.brief,
				// A prompt that was open when we went down is still on screen.
				message: s.status === "waiting" ? (s.message ?? "Waiting on screen") : s.message,
			});
		}
		this.emit("change");
	}

	#ensure(ev: AgentEvent): Session {
		const now = Date.now();
		let s = this.#sessions.get(ev.session_id);
		if (!s) {
			s = {
				id: ev.session_id,
				...projectOf(ev.cwd),
				cwd: ev.cwd,
				status: "idle",
				attention: false,
				firstSeen: now,
				updatedAt: now,
				prompts: [],
			};
			this.#sessions.set(s.id, s);
		}
		if (ev.cwd && ev.cwd !== s.cwd) Object.assign(s, { cwd: ev.cwd }, projectOf(ev.cwd));
		if (ev.transcript_path) s.transcriptPath = ev.transcript_path;
		s.updatedAt = now;
		return s;
	}

	#clearPrompts(s: Session, match: (p: Prompt) => boolean = () => true): void {
		const gone = s.prompts.filter(match);
		if (gone.length === 0) return;
		for (const p of gone) this.#settle(p.id, null);
		s.prompts = s.prompts.filter((p) => !match(p));
	}

	#settle(promptId: string, decision: PromptDecision): void {
		const resolve = this.#waiters.get(promptId);
		this.#waiters.delete(promptId);
		resolve?.(decision);
	}
}

/** Stable digest of a tool input, shared with the hook script so PostToolUse can be matched to its prompt. */
export function digestToolInput(input: Record<string, unknown> | undefined): string {
	const { answers: _a, ...rest } = input ?? {};
	return createHash("sha1").update(stableStringify(rest)).digest("hex").slice(0, 16);
}

export function stableStringify(v: unknown): string {
	if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
	if (v && typeof v === "object") {
		return `{${Object.keys(v)
			.sort()
			.map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`)
			.join(",")}}`;
	}
	return JSON.stringify(v) ?? "null";
}

function toPrompt(ev: AgentEvent): Prompt {
	const toolName = ev.tool_name ?? "Tool";
	const input = ev.tool_input ?? {};
	const base = {
		id: randomUUID(),
		toolName,
		toolInput: input,
		digest: digestToolInput(input),
		suggestions: Array.isArray(ev.permission_suggestions) ? ev.permission_suggestions : [],
		createdAt: Date.now(),
	};

	const questions = toolName === "AskUserQuestion" ? parseQuestions(input.questions) : [];
	if (questions.length > 0) {
		return { ...base, kind: "question", title: questions[0].header ?? "Question", detail: questions[0].question, questions };
	}
	const summary = typeof input.description === "string" ? input.description : undefined;
	return {
		...base,
		kind: "permission",
		title: prettyTool(toolName),
		detail: describeInput(toolName, input),
		summary,
		always: alwaysChoice(base.suggestions),
		questions: [],
	};
}

/** Pick the suggestions that only widen allow rules or directories, and describe them for the key. */
export function alwaysChoice(suggestions: unknown[]): Prompt["always"] {
	const ok = suggestions.filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && ["addRules", "addDirectories"].includes((x as { type?: string }).type ?? ""));
	if (ok.length === 0) return undefined;
	const first = ok[0];
	let label = "always";
	if (first.type === "addDirectories" && Array.isArray(first.directories)) {
		label = `dir ${String(first.directories[0]).split(/[\\/]/).filter(Boolean).at(-1) ?? ""}`;
	} else if (first.type === "addRules" && Array.isArray(first.rules)) {
		const r = first.rules[0] as { toolName?: string; ruleContent?: string } | undefined;
		label = r?.ruleContent ?? r?.toolName ?? "rule";
	}
	return { label, permissions: ok };
}

function parseQuestions(raw: unknown): PromptQuestion[] {
	if (!Array.isArray(raw)) return [];
	return raw
		.filter((q) => q && typeof q.question === "string" && Array.isArray(q.options))
		.map((q) => ({
			question: q.question,
			header: typeof q.header === "string" ? q.header : undefined,
			multiSelect: !!q.multiSelect,
			options: q.options
				.filter((o: unknown) => o && typeof (o as PromptOption).label === "string")
				.map((o: PromptOption) => ({ label: o.label, description: o.description })),
		}));
}

/** "mcp__github__create_issue" -> "github: create issue". */
export function prettyTool(name: string): string {
	const m = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(name);
	if (m) return `${m[1]}: ${m[2].replace(/_/g, " ")}`;
	if (name === "ExitPlanMode") return "Plan";
	return name;
}

function describeInput(tool: string, input: Record<string, unknown>): string {
	const str = (k: string) => (typeof input[k] === "string" ? (input[k] as string) : undefined);
	switch (tool) {
		case "Bash":
		case "PowerShell":
			return str("command") ?? "";
		case "Edit":
		case "Write":
		case "Read":
		case "NotebookEdit":
			return str("file_path") ?? str("notebook_path") ?? "";
		case "WebFetch":
			return str("url") ?? "";
		case "WebSearch":
			return str("query") ?? "";
		case "ExitPlanMode":
			return (str("plan") ?? "").replace(/^#+\s*/gm, "").slice(0, 400);
		default: {
			for (const k of ["command", "file_path", "path", "url", "query", "description", "prompt"]) if (str(k)) return str(k)!;
			const first = Object.values(input).find((v) => typeof v === "string");
			return typeof first === "string" ? first : JSON.stringify(input).slice(0, 300);
		}
	}
}
