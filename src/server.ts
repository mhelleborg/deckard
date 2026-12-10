import http from "node:http";
import type { DeckManager } from "./deck.js";
import type { AgentEvent, Session, SessionStore, UsageWindow } from "./sessions.js";
import { SIMULATOR_HTML } from "./simulator.js";

export const DEFAULT_PORT = 47800;
/** How long a PermissionRequest hook may wait for the deck (the hook's own timeout is 600 s). */
const PROMPT_WAIT_MS = 590_000;

export type ServerHooks = {
	/** Called for every event/prompt before it is applied, to learn process/window details. */
	enrich(ev: AgentEvent, session: Session): Promise<void>;
	log(msg: string): void;
};

/**
 * Loopback-only HTTP endpoint.
 *
 *   POST /event          lifecycle events from the hook script
 *   POST /prompt         PermissionRequest from the hook script; held open until the deck answers
 *   POST /usage          plan usage and session cost from the status line script
 *   GET  /state          sessions and counts
 *   GET  /deck?device=   current key images of a device panel ("virtual" always exists)
 *   POST /deck/press     {device, index, long} press a key (simulator, tests)
 *   GET  /               simulator page
 *
 * POSTs require the X-Deckard header and a JSON body, so web pages cannot forge them (no CORS is ever granted),
 * and the Host header must be loopback (defeats DNS rebinding).
 */
export function startServer(store: SessionStore, decks: DeckManager, hooks: ServerHooks, port = DEFAULT_PORT): http.Server {
	const server = http.createServer(async (req, res) => {
		try {
			const url = new URL(req.url ?? "/", "http://localhost");
			if (!isLoopbackHost(req.headers.host, port)) return send(res, 403, { error: "bad host" });

			if (req.method === "GET") {
				if (url.pathname === "/") return sendHtml(res, SIMULATOR_HTML);
				if (url.pathname === "/state") return send(res, 200, { sessions: store.list(), counts: store.counts() });
				if (url.pathname === "/deck") {
					const d = decks.deck(url.searchParams.get("device") ?? "virtual");
					return send(res, 200, {
						device: d.deviceId,
						layout: d.layout,
						nav: d.nav.view,
						images: d.images(),
						devices: decks.decks().map((x) => x.deviceId),
					});
				}
				return send(res, 404, { error: "not found" });
			}

			if (req.method !== "POST") return send(res, 405, { error: "method not allowed" });
			if (req.headers["x-deckard"] !== "1" || !String(req.headers["content-type"]).startsWith("application/json")) {
				return send(res, 403, { error: "missing X-Deckard header" });
			}
			const body = await readJson(req);

			if (url.pathname === "/event") {
				const ev = body as AgentEvent;
				if (typeof ev.session_id !== "string" || typeof ev.hook_event_name !== "string") return send(res, 400, { error: "bad event" });
				const s = store.apply(ev);
				if (s) await hooks.enrich(ev, s).catch((e) => hooks.log(`enrich failed: ${e}`));
				return send(res, 204);
			}

			if (url.pathname === "/prompt") {
				const ev = body as AgentEvent;
				if (typeof ev.session_id !== "string") return send(res, 400, { error: "bad prompt" });
				const { session, prompt, decision } = store.addPrompt(ev);
				await hooks.enrich(ev, session).catch((e) => hooks.log(`enrich failed: ${e}`));
				hooks.log(`prompt ${prompt.kind} ${prompt.toolName} for ${session.id}`);
				// If the hook goes away (session interrupted, hook timeout), drop the prompt.
				const onClose = () => store.cancelPrompt(prompt.id);
				res.on("close", onClose);
				const timer = setTimeout(() => store.cancelPrompt(prompt.id), PROMPT_WAIT_MS);
				const d = await decision;
				clearTimeout(timer);
				res.off("close", onClose);
				hooks.log(`prompt ${prompt.id} -> ${d ? d.behavior : "screen"}`);
				return send(res, 200, { decision: d });
			}

			if (url.pathname === "/usage") {
				const u = body as Record<string, unknown>;
				const stats = { cost: num(u.cost), added: num(u.added), removed: num(u.removed) };
				const usage = { fiveHour: usageWindow(u.five_hour), sevenDay: usageWindow(u.seven_day), at: Date.now() };
				store.setUsage(usage, typeof u.session_id === "string" ? u.session_id : undefined, Object.values(stats).some((v) => v !== undefined) ? stats : undefined);
				return send(res, 204);
			}

			if (url.pathname === "/deck/press") {
				const { device = "virtual", index, long = false } = body as { device?: string; index: number; long?: boolean };
				const d = decks.deck(device);
				const ok = await d.press(Number(index), !!long);
				decks.renderAll();
				return send(res, 200, { ok, nav: d.nav.view });
			}

			return send(res, 404, { error: "not found" });
		} catch (e) {
			hooks.log(`request failed: ${e}`);
			if (!res.headersSent) send(res, 500, { error: String(e) });
		}
	});

	server.on("error", (err) => hooks.log(`Deckard server error: ${err.message}`));
	server.listen(port, "127.0.0.1", () => hooks.log(`Deckard listening on http://127.0.0.1:${port}`));
	return server;
}

function num(v: unknown): number | undefined {
	return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/** {pct, resets_at (epoch seconds)} from the status line script. */
function usageWindow(v: unknown): UsageWindow | undefined {
	const w = v as { pct?: unknown; resets_at?: unknown } | undefined;
	const pct = num(w?.pct);
	if (pct === undefined) return undefined;
	const resets = num(w?.resets_at);
	return { pct: Math.max(0, Math.min(100, pct)), resetsAt: resets ? resets * 1000 : undefined };
}

function isLoopbackHost(host: string | undefined, port: number): boolean {
	return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

function readJson(req: http.IncomingMessage): Promise<unknown> {
	return new Promise((resolve, reject) => {
		let body = "";
		req.setEncoding("utf8");
		req.on("data", (chunk) => {
			body += chunk;
			if (body.length > 2_000_000) req.destroy(new Error("body too large"));
		});
		req.on("end", () => {
			try {
				resolve(JSON.parse(body || "{}"));
			} catch (e) {
				reject(e);
			}
		});
		req.on("error", reject);
	});
}

function send(res: http.ServerResponse, status: number, data?: unknown): void {
	if (res.writableEnded) return;
	if (data === undefined) {
		res.writeHead(status).end();
		return;
	}
	res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
}

function sendHtml(res: http.ServerResponse, html: string): void {
	res.writeHead(200, { "content-type": "text/html; charset=utf-8", "x-frame-options": "DENY" }).end(html);
}
