import { open, stat } from "node:fs/promises";

/**
 * Reading a session's transcript (JSONL) for what the hooks do not say: how full the context window is, how it got
 * there, and how fast it is filling. Read incrementally: each poll only parses what was appended since the last one.
 */

export type ContextUse = { tokens: number; limit: number };

export type ContextInfo = ContextUse & {
	model?: string;
	/** Context size after each main-agent reply, oldest first (the last HISTORY_LEN); compactions show as drops. */
	history: number[];
	/** Compactions in the part of the transcript that was read. */
	compactions: number;
	/** Size at which the session last auto-compacted: where it will likely compact again. */
	compactAt?: number;
	/** Average growth per user turn over the last few turns since the last compaction. */
	perTurn?: number;
	/** User turns since the last compaction (or the start). */
	turns: number;
	/** Output tokens of all main-agent replies read. */
	outputTokens: number;
	/** Share of the last reply's input that came from the prompt cache (0..1). */
	cacheHit?: number;
};

export const HISTORY_LEN = 48;
const GROWTH_TURNS = 5;
/** On first read of a long transcript, only its end is parsed (counts then cover that part). */
const FIRST_READ_BYTES = 16 * 1024 * 1024;
const CHUNK_BYTES = 1024 * 1024;

type Entry = {
	type?: string;
	subtype?: string;
	isSidechain?: boolean;
	isMeta?: boolean;
	compactMetadata?: { trigger?: string; preTokens?: number; postTokens?: number };
	message?: { id?: string; model?: string; content?: unknown; usage?: Record<string, unknown> };
};

/** Parses transcript lines as they arrive and keeps the running context picture. */
export class ContextScanner {
	/** Bytes of the file consumed so far (complete lines only). */
	offset = 0;
	#partial = "";
	#tokens: number | undefined;
	#model: string | undefined;
	#history: number[] = [];
	#compactions = 0;
	#compactAt: number | undefined;
	/** Context size when each user turn since the last compaction started. */
	#turnStarts: number[] = [];
	#output = 0;
	#cacheHit: number | undefined;
	#lastId: string | undefined;

	constructor(private readonly override?: number) {}

	/** Feed decoded text; a trailing partial line is kept until the rest arrives. */
	feed(text: string): void {
		const lines = (this.#partial + text).split("\n");
		this.#partial = lines.pop() ?? "";
		for (const line of lines) this.#line(line);
	}

	#line(line: string): void {
		const compact = line.includes('"compact_boundary"');
		const usage = line.includes('"usage"');
		const user = line.includes('"type":"user"');
		if (!compact && !usage && !user) return;
		let e: Entry;
		try {
			e = JSON.parse(line);
		} catch {
			return; // Cut off by a tail read, or not JSON.
		}
		if (e.isSidechain) return;

		if (compact && e.subtype === "compact_boundary" && typeof e.compactMetadata?.postTokens === "number") {
			this.#compactions++;
			if (e.compactMetadata.trigger === "auto" && typeof e.compactMetadata.preTokens === "number") this.#compactAt = e.compactMetadata.preTokens;
			this.#tokens = e.compactMetadata.postTokens;
			this.#push(this.#tokens);
			this.#turnStarts = [];
			this.#lastId = undefined;
			return;
		}

		if (e.type === "user" && !e.isMeta && isHumanTurn(e.message?.content)) {
			if (this.#tokens !== undefined) this.#turnStarts.push(this.#tokens);
			return;
		}

		const u = e.message?.usage;
		if (e.type !== "assistant" || !u) return;
		// One reply is written as several lines (one per content block) carrying the same usage.
		const id = e.message?.id;
		if (id && id === this.#lastId) return;
		this.#lastId = id;
		const n = (k: string) => (typeof u[k] === "number" ? (u[k] as number) : 0);
		const tokens = n("input_tokens") + n("cache_creation_input_tokens") + n("cache_read_input_tokens");
		if (tokens === 0) return;
		this.#tokens = tokens;
		this.#model = e.message?.model ?? this.#model;
		this.#output += n("output_tokens");
		this.#cacheHit = n("cache_read_input_tokens") / tokens;
		this.#push(tokens);
	}

	#push(tokens: number): void {
		this.#history.push(tokens);
		if (this.#history.length > HISTORY_LEN) this.#history.splice(0, this.#history.length - HISTORY_LEN);
	}

	result(): ContextInfo | undefined {
		if (this.#tokens === undefined) return undefined;
		const tokens = this.#tokens;
		const starts = this.#turnStarts;
		let perTurn: number | undefined;
		if (starts.length >= 2) {
			// Growth from the start of the turn GROWTH_TURNS back to now, over the turns in between.
			const from = Math.max(0, starts.length - GROWTH_TURNS);
			const grew = tokens - starts[from];
			if (grew > 0) perTurn = Math.round(grew / (starts.length - from));
		}
		return {
			tokens,
			limit: contextLimit(this.#model, Math.max(tokens, this.#compactAt ?? 0), this.override),
			model: this.#model,
			history: [...this.#history],
			compactions: this.#compactions,
			compactAt: this.#compactAt,
			perTurn,
			turns: starts.length,
			outputTokens: this.#output,
			cacheHit: this.#cacheHit,
		};
	}
}

/** A message the person typed: text, not a tool result, not a machine message (those start with a tag). */
function isHumanTurn(content: unknown): boolean {
	if (typeof content === "string") return !content.trimStart().startsWith("<");
	if (!Array.isArray(content)) return false;
	return !content.some((b) => b?.type === "tool_result") && content.some((b) => b?.type === "text" && typeof b.text === "string" && !b.text.trimStart().startsWith("<"));
}

/** Context use from a piece of transcript text (whole lines). Undefined if it holds no usage or compaction. */
export function contextFromTranscript(text: string, override?: number): ContextUse | undefined {
	const s = new ContextScanner(override);
	s.feed(text.endsWith("\n") ? text : text + "\n");
	const r = s.result();
	return r && { tokens: r.tokens, limit: r.limit };
}

/**
 * The context window: DECKARD_CONTEXT_LIMIT if set; 1M for "[1m]" models and the Claude 5 family; otherwise 200k.
 * Never less than what is in use (a 200k guess for a 1M session would show over 100%).
 */
export function contextLimit(model: string | undefined, tokens: number, override?: number): number {
	if (override && override > 0) return Math.max(override, tokens);
	const big = !!model && (/\[1m\]/i.test(model) || /claude-(?:opus|sonnet|haiku|fable)-(?:[5-9]|\d{2})/i.test(model));
	const limit = big ? 1_000_000 : 200_000;
	return tokens > limit ? 1_000_000 : limit;
}

/**
 * Bring a scanner up to date with its file: parse what was appended since the last call (or, first time, up to the
 * last FIRST_READ_BYTES). Returns the scanner to keep: a new one if the file was replaced or truncated.
 */
export async function updateScanner(file: string, scanner = new ContextScanner(defaultOverride())): Promise<ContextScanner> {
	const { size } = await stat(file);
	if (size < scanner.offset) scanner = new ContextScanner(defaultOverride());
	// Long transcript, first read: start near the end. The first line read is cut off; it fails to parse and is skipped.
	if (scanner.offset === 0 && size > FIRST_READ_BYTES) scanner.offset = size - FIRST_READ_BYTES;
	if (size === scanner.offset) return scanner;
	const fh = await open(file, "r");
	try {
		const buf = Buffer.alloc(CHUNK_BYTES);
		let pos = scanner.offset;
		// Decode across chunk edges without splitting a multi-byte character.
		const decoder = new TextDecoder("utf-8");
		while (pos < size) {
			const { bytesRead } = await fh.read(buf, 0, Math.min(CHUNK_BYTES, size - pos), pos);
			if (bytesRead === 0) break;
			pos += bytesRead;
			scanner.feed(decoder.decode(buf.subarray(0, bytesRead), { stream: pos < size }));
		}
		scanner.offset = pos;
	} finally {
		await fh.close();
	}
	return scanner;
}

function defaultOverride(): number | undefined {
	return Number(process.env.DECKARD_CONTEXT_LIMIT) || undefined;
}
