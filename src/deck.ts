import type { BriefOutcome } from "./brief.js";
import type { KnownProject } from "./catalog.js";
import type { PastSession } from "./history.js";
import { isAnimated, renderInbox, renderKey, type Frame } from "./render.js";
import type { PromptDecision, Session, SessionStore } from "./sessions.js";
import { answersFor, buildView, HOME, isStale, soleOpenPrompt, usageGauge, type Cell, type Layout, type Nav } from "./view.js";

/** Something that can show an image: a Stream Deck key, or a simulated one. */
export interface KeySink {
	setImage(image: string): Promise<void> | void;
	showOk?(): Promise<void> | void;
	showAlert?(): Promise<void> | void;
}

export type DeckHost = {
	store: SessionStore;
	/** Bring a session's window to the front. */
	focus(session: Session): Promise<boolean>;
	/** Switch a device to the Deckard profile, or back to the previous one (profile undefined). */
	switchProfile(deviceId: string, profile?: string): Promise<void>;
	/** Open the session's brief, or start writing one (force: always write a new one). */
	brief(session: Session, force: boolean): Promise<BriefOutcome>;
	/** Write and open the session's diff page. */
	diff(session: Session): Promise<boolean>;
	/** Known project folders (cached), and a nudge to re-read them. */
	projects(): KnownProject[];
	refreshProjects(): void;
	/** Start a new Claude Code session in a project folder. */
	launch(project: KnownProject): Promise<boolean>;
	/** Past sessions that could be resumed (cached), and a nudge to re-read them. */
	history(): PastSession[];
	refreshHistory(): void;
	/** Resume a past session in a new terminal. */
	resume(past: PastSession): Promise<boolean>;
	/** End a terminal session: stop Claude Code, close its tab, and drop it from the store. */
	end(session: Session): Promise<boolean>;
	log(msg: string): void;
};

export const PROFILE = "profiles/Deckard";
const LONG_PRESS_MS = 350;
const TICK_MS = 500;
/** A second press on the same project (or past session) within this time does not start a second session. */
const LAUNCH_GUARD_MS = 4000;

/** One device's panel: its slot keys, where the user is, and what each key currently shows. */
export class DeckController {
	nav: Nav = HOME;
	readonly #keys = new Map<number, { id: string; sink: KeySink }>();
	readonly #last = new Map<number, string>();
	#cells: Cell[] = [];
	#launched = { path: "", at: 0 };

	constructor(
		readonly deviceId: string,
		public layout: Layout,
		private readonly host: DeckHost,
	) {}

	get size(): number {
		return this.layout.columns * this.layout.rows;
	}

	attach(index: number, id: string, sink: KeySink): void {
		this.#keys.set(index, { id, sink });
		this.#last.delete(index);
	}

	detach(id: string): boolean {
		for (const [i, k] of this.#keys) {
			if (k.id === id) {
				this.#keys.delete(i);
				this.#last.delete(i);
			}
		}
		return this.#keys.size > 0;
	}

	indexOf(id: string): number | undefined {
		for (const [i, k] of this.#keys) if (k.id === id) return i;
		return undefined;
	}

	get hasKeys(): boolean {
		return this.#keys.size > 0;
	}

	/** Current images (for the simulator). */
	images(): string[] {
		return Array.from({ length: this.size }, (_, i) => this.#last.get(i) ?? "");
	}

	cells(): Cell[] {
		return this.#cells;
	}

	render(frame: Frame, force = false): void {
		const sessions = this.host.store.list();
		if (isStale(sessions, this.nav)) this.nav = this.nav.view === "prompt" ? this.nav.from : HOME;
		this.#cells = buildView(sessions, this.nav, this.layout, frame.now ?? Date.now(), this.host.projects(), this.host.history(), this.host.store.usage);
		for (const [i, { sink }] of this.#keys) {
			const cell = this.#cells[i] ?? { key: { kind: "empty" as const } };
			if (!force && this.#last.has(i) && !isAnimated(cell.key) && this.#lastModel.get(i) === modelKey(cell)) continue;
			const image = renderKey(cell.key, frame);
			this.#lastModel.set(i, modelKey(cell));
			if (this.#last.get(i) === image) continue;
			this.#last.set(i, image);
			void Promise.resolve(sink.setImage(image)).catch((e) => this.host.log(`setImage failed: ${e}`));
		}
	}

	readonly #lastModel = new Map<number, string>();

	/** Handle a press on key `index`. Returns false if nothing happened. */
	async press(index: number, long: boolean): Promise<boolean> {
		const cell = this.#cells[index];
		const sink = this.#keys.get(index)?.sink;
		const press = cell?.press;
		if (!press) return false;
		const { store } = this.host;

		switch (press.type) {
			case "exit":
				this.nav = HOME;
				await this.host.switchProfile(this.deviceId);
				return true;
			case "back":
				this.nav =
					this.nav.view === "prompt" || this.nav.view === "session" || this.nav.view === "end"
						? this.nav.from
						: this.nav.view === "restoreFolders"
							? { view: "restore", folder: this.nav.folder, page: 0 }
							: HOME;
				return true;
			case "page":
				if (this.nav.view === "home" || this.nav.view === "group" || this.nav.view === "projects" || this.nav.view === "restore" || this.nav.view === "restoreFolders") {
					this.nav = { ...this.nav, page: press.to };
				}
				return true;
			case "restore":
				this.host.refreshHistory();
				this.host.refreshProjects();
				this.nav = { view: "restore", page: 0 };
				return true;
			case "folders":
				this.nav = { view: "restoreFolders", folder: this.nav.view === "restore" ? this.nav.folder : undefined, page: 0 };
				return true;
			case "filter":
				this.nav = { view: "restore", folder: press.folder, page: 0 };
				return true;
			case "resume": {
				const past = this.host.history().find((p) => p.id === press.id);
				if (!past) return false;
				if (!this.#guard(past.id)) return false;
				const ok = await this.host.resume(past).catch((e) => (this.host.log(`resume failed: ${e}`), false));
				if (!ok) {
					await sink?.showAlert?.();
					return false;
				}
				await sink?.showOk?.();
				// Back to the overview, where the session shows up again with its first hook event.
				this.nav = HOME;
				return true;
			}
			case "projects":
				this.host.refreshProjects();
				this.nav = { view: "projects", page: 0 };
				return true;
			case "launch": {
				const project = this.host.projects().find((p) => p.path === press.path);
				if (!project) return false;
				// Long press: resume one of this folder's past sessions instead.
				if (long) {
					this.host.refreshHistory();
					this.nav = { view: "restore", folder: project.path, page: 0 };
					return true;
				}
				if (!this.#guard(project.path)) return false;
				const ok = await this.host.launch(project).catch((e) => (this.host.log(`launch failed: ${e}`), false));
				if (!ok) {
					await sink?.showAlert?.();
					return false;
				}
				await sink?.showOk?.();
				// Back to the overview, where the new session will appear.
				this.nav = HOME;
				return true;
			}
			case "diff": {
				const s = store.get(press.id);
				if (!s) return false;
				const ok = await this.host.diff(s).catch((e) => (this.host.log(`diff failed: ${e}`), false));
				if (!ok) await sink?.showAlert?.();
				return ok;
			}
			case "group":
				this.nav = { view: "group", project: press.project, page: 0 };
				return true;
			case "session": {
				const s = store.get(press.id);
				if (!s) return false;
				// Long press: the session menu (focus, brief, answer).
				if (long && (this.nav.view === "home" || this.nav.view === "group")) {
					this.nav = { view: "session", sessionId: s.id, from: this.nav };
					return true;
				}
				if (s.prompts.length > 0) {
					this.openPrompt(s, s.prompts[0].id);
					return true;
				}
				// A new brief is waiting: the key says so, and pressing it opens the brief.
				if (s.brief?.status === "ready" && !s.brief.seen) {
					store.acknowledge(s.id);
					return this.#brief(s, false, sink);
				}
				store.acknowledge(s.id);
				const ok = await this.host.focus(s);
				if (!ok) await sink?.showAlert?.();
				return ok;
			}
			case "screen": {
				const s = store.get(press.id);
				if (!s) return false;
				const ok = await this.host.focus(s);
				if (!ok) await sink?.showAlert?.();
				return ok;
			}
			case "brief": {
				const s = store.get(press.id);
				return s ? this.#brief(s, long, sink) : false;
			}
			case "prompt": {
				const s = store.get(press.id);
				if (!s?.prompts[0]) return false;
				this.openPrompt(s, s.prompts[0].id);
				return true;
			}
			case "end": {
				const s = store.get(press.id);
				if (!s) return false;
				this.nav = { view: "end", sessionId: s.id, from: this.nav.view === "session" ? this.nav : { view: "session", sessionId: s.id, from: { view: "home", page: 0 } } };
				return true;
			}
			case "confirmEnd": {
				const s = store.get(press.id);
				if (!s || this.nav.view !== "end") return false;
				const list = this.nav.from.from;
				const ok = await this.host.end(s).catch((e) => (this.host.log(`end failed: ${e}`), false));
				if (!ok) {
					await sink?.showAlert?.();
					return false;
				}
				await sink?.showOk?.();
				this.nav = list;
				return true;
			}
			case "permission":
			case "pick":
			case "submit":
				return this.#answer(press, sink);
		}
	}

	/** False when the same thing was launched moments ago (a double tap); otherwise remembers this launch. */
	#guard(what: string): boolean {
		const now = Date.now();
		if (this.#launched.path === what && now - this.#launched.at < LAUNCH_GUARD_MS) return false;
		this.#launched = { path: what, at: now };
		return true;
	}

	/** Brief key: open the brief, or start writing one (long press: write a fresh one). */
	async #brief(s: Session, force: boolean, sink?: KeySink): Promise<boolean> {
		const outcome = await this.host.brief(s, force).catch((e) => {
			this.host.log(`brief failed: ${e}`);
			return "unavailable" as const;
		});
		if (outcome === "busy" || outcome === "unavailable") {
			await sink?.showAlert?.();
			return false;
		}
		return true;
	}

	openPrompt(session: Session, promptId: string): void {
		const from = this.nav.view === "prompt" ? this.nav.from : this.nav;
		this.nav = { view: "prompt", sessionId: session.id, promptId, step: 0, picks: [], from };
	}

	async #answer(press: Extract<Cell["press"], { type: "permission" | "pick" | "submit" }>, sink?: KeySink): Promise<boolean> {
		const nav = this.nav;
		if (nav.view !== "prompt") return false;
		const { store } = this.host;
		const session = store.get(nav.sessionId);
		const prompt = session?.prompts.find((p) => p.id === nav.promptId);
		if (!session || !prompt) return false;

		let decision: PromptDecision | undefined;
		if (press.type === "permission") {
			decision =
				press.choice === "deny"
					? { behavior: "deny", message: "Denied from Stream Deck" }
					: press.choice === "always"
						? { behavior: "allow", updatedPermissions: prompt.always?.permissions ?? [] }
						: { behavior: "allow" };
		} else {
			const step = nav.step;
			const q = prompt.questions[step];
			const picks = nav.picks.map((p) => [...p]);
			if (press.type === "pick") {
				const cur = picks[step] ?? [];
				picks[step] = q.multiSelect ? (cur.includes(press.label) ? cur.filter((l) => l !== press.label) : [...cur, press.label]) : [press.label];
				if (q.multiSelect) {
					this.nav = { ...nav, picks };
					return true;
				}
			} else if (!(picks[step]?.length)) {
				await sink?.showAlert?.();
				return false;
			}
			if (step < prompt.questions.length - 1) {
				this.nav = { ...nav, picks, step: step + 1 };
				return true;
			}
			decision = { behavior: "allow", updatedInput: { ...prompt.toolInput, answers: answersFor(prompt, picks) } };
		}

		store.answer(session.id, prompt.id, decision);
		this.nav = nav.from;
		// Another prompt waiting in the same session: go straight to it.
		const next = store.get(session.id)?.prompts[0];
		if (next) this.openPrompt(session, next.id);
		await sink?.showOk?.();
		return true;
	}
}

/** All devices' panels, plus inbox keys and the render loop. */
export class DeckManager {
	readonly #decks = new Map<string, DeckController>();
	readonly #inbox = new Map<string, { deviceId: string; sink: KeySink; last?: string }>();
	readonly #downAt = new Map<string, number>();
	#frame: Frame = { blinkOn: true, tick: 0 };
	#timer: NodeJS.Timeout | undefined;

	constructor(private readonly host: DeckHost) {
		host.store.on("change", () => this.renderAll());
	}

	start(): void {
		this.#timer ??= setInterval(() => {
			this.#frame = { blinkOn: !this.#frame.blinkOn, tick: this.#frame.tick + 1, now: Date.now() };
			this.renderAll();
		}, TICK_MS);
		this.#timer.unref?.();
	}

	stop(): void {
		clearInterval(this.#timer);
		this.#timer = undefined;
	}

	deck(deviceId: string, layout?: Layout): DeckController {
		let d = this.#decks.get(deviceId);
		if (!d) {
			d = new DeckController(deviceId, layout ?? { columns: 5, rows: 3 }, this.host);
			this.#decks.set(deviceId, d);
		} else if (layout) d.layout = layout;
		return d;
	}

	decks(): DeckController[] {
		return [...this.#decks.values()];
	}

	attachSlot(deviceId: string, layout: Layout, index: number, id: string, sink: KeySink): void {
		const d = this.deck(deviceId, layout);
		d.attach(index, id, sink);
		d.render(this.#frame, true);
	}

	detach(id: string): void {
		this.#inbox.delete(id);
		for (const d of this.#decks.values()) d.detach(id);
	}

	attachInbox(id: string, deviceId: string, sink: KeySink): void {
		this.#inbox.set(id, { deviceId, sink });
		this.#renderInbox(true);
	}

	keyDown(id: string): void {
		this.#downAt.set(id, Date.now());
	}

	/** Key released: act now, so a long press can be told apart from a short one. */
	async keyUp(id: string): Promise<void> {
		const long = Date.now() - (this.#downAt.get(id) ?? Date.now()) >= LONG_PRESS_MS;
		this.#downAt.delete(id);

		const inbox = this.#inbox.get(id);
		if (inbox) return this.openFromInbox(inbox.deviceId);

		for (const d of this.#decks.values()) {
			const index = d.indexOf(id);
			if (index === undefined) continue;
			await d.press(index, long);
			d.render(this.#frame);
			return;
		}
	}

	/**
	 * Inbox pressed: open the Deckard profile, straight at the prompt if exactly one is open. With no prompts and
	 * exactly one new brief, open the brief instead and stay on the current profile.
	 */
	async openFromInbox(deviceId: string): Promise<void> {
		const sessions = this.host.store.list();
		const briefs = sessions.filter((s) => s.brief?.status === "ready" && !s.brief.seen);
		if (briefs.length === 1 && !sessions.some((s) => s.prompts.length > 0)) {
			this.host.store.acknowledge(briefs[0].id);
			await this.host.brief(briefs[0], false);
			return;
		}
		const d = this.deck(deviceId);
		d.nav = HOME;
		const only = soleOpenPrompt(sessions);
		if (only) d.openPrompt(only.session, only.prompt.id);
		await this.host.switchProfile(deviceId, PROFILE);
		d.render(this.#frame, true);
	}

	renderAll(): void {
		for (const d of this.#decks.values()) if (d.hasKeys) d.render(this.#frame);
		this.#renderInbox();
	}

	#renderInbox(force = false): void {
		if (this.#inbox.size === 0) return;
		const now = this.#frame.now ?? Date.now();
		const image = renderInbox(this.host.store.counts(now), this.#frame, usageGauge(this.host.store.usage, now));
		for (const k of this.#inbox.values()) {
			if (!force && k.last === image) continue;
			k.last = image;
			void Promise.resolve(k.sink.setImage(image)).catch(() => {});
		}
	}
}

function modelKey(cell: Cell): string {
	return JSON.stringify(cell.key, (k, v) => (k === "toolInput" || k === "suggestions" ? undefined : v));
}
