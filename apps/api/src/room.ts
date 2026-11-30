import { DurableObject } from "cloudflare:workers";

import * as auth from "./auth";

import type { Env } from "./env";

const MAX_SOCKETS = 32;
const MAX_SIGNAL = 16 * 1024;
const FLUSH_BYTES = 1024 * 1024;
const IDLE = 24 * 3600 * 1000;

/**
 * How big a room may get: "free" rooms need no sign-in or human check, so they
 * are small and short.
 */
export type Size = "full" | "free";

/** What a room of each size allows. */
export const SIZES: Record<
	Size,
	{ peers: number; relayPerDay: number; lasts: number | undefined }
> = {
	full: { peers: 16, relayPerDay: 2 * 1024 ** 3, lasts: undefined },
	free: { peers: 4, relayPerDay: 64 * 1024 ** 2, lasts: 3600_000 },
};

/** What peers read when a limit stops something, and why. */
export const NOTICES = {
	full: (peers: number) =>
		`This room is full: free rooms hold ${peers} people. Sign in to open rooms for 16.`,
	relay: (mb: number) =>
		`This room used its ${mb} MB of relayed traffic for today. People who can't connect directly to the host stop getting updates; sign in for rooms with 2 GB.`,
	closed:
		"This free room closed after an hour. Sign in to open rooms that stay open while you use them.",
};

/** The WebSocket close code for a free room that reached its hour. */
export const EXPIRED = 4010;
const PEER = /^[a-z0-9]{8}$/;

type Peer = {
	id: string;
	name: string;
	host: boolean;
	joined: boolean;
	/**
	 * Whether the peer's browser can run a machine, so it can take one in a
	 * hand-off.
	 */
	runs: boolean;
};

type Message = Record<string, unknown> & { t: string };

function parse(text: string): Message | undefined {
	try {
		var value: unknown = JSON.parse(text);
	} catch {
		return;
	}
	if (
		typeof value !== "object" ||
		value === null ||
		!("t" in value) ||
		typeof value.t !== "string"
	)
		return;
	return value as Message;
}

function peerId(): string {
	let bytes = crypto.getRandomValues(new Uint8Array(8));
	return [...bytes]
		.map((b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36])
		.join("");
}

/**
 * One bridge room: WebRTC signaling, host election and hand-off, and a relay
 * for peers that cannot connect directly. The link holds a secret s. The room
 * id is sha256(sha256(s)), and joining sends sha256(s) as proof, so the server
 * never learns s.
 */
type Ice = { servers: unknown; until: number };

export class Room extends DurableObject<Env> {
	#ice: Ice | undefined;
	#size: Size = "full";
	/** When a free room closes, in ms since the epoch. */
	#ends: number | undefined;
	#warned = false;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		ctx.blockConcurrencyWhile(async () => {
			ctx.storage.sql.exec(
				"CREATE TABLE IF NOT EXISTS relay (day TEXT PRIMARY KEY, bytes INTEGER NOT NULL)",
			);
			this.#size = (await ctx.storage.get<Size>("size")) ?? "full";
			this.#ends = await ctx.storage.get<number>("ends");
		});
	}

	/** Opens the room for joins. Called once by POST /api/rooms. */
	async open(id: string, size: Size = "full"): Promise<void> {
		let existing = await this.ctx.storage.get<string>("id");
		if (existing && existing !== id) throw new Error("room id mismatch");
		let lasts = SIZES[size].lasts;
		this.#size = size;
		this.#ends = lasts === undefined ? undefined : Date.now() + lasts;
		await this.ctx.storage.put({ id, size, ends: this.#ends });
		await this.ctx.storage.setAlarm(this.#ends ?? Date.now() + IDLE);
	}

	override async fetch(request: Request): Promise<Response> {
		if (request.headers.get("upgrade") !== "websocket")
			return new Response("Expected a WebSocket", { status: 426 });
		if (!(await this.ctx.storage.get("id")))
			return new Response("No such room", { status: 404 });
		if (this.ctx.getWebSockets().length >= MAX_SOCKETS)
			return new Response("This room is full", { status: 429 });
		let [client, server] = Object.values(new WebSocketPair());
		this.ctx.acceptWebSocket(server!);
		server!.serializeAttachment({
			id: peerId(),
			name: "",
			host: false,
			runs: false,
			joined: false,
		} satisfies Peer);
		return new Response(null, { status: 101, webSocket: client });
	}

	#peers(): [WebSocket, Peer][] {
		return this.ctx
			.getWebSockets()
			.map((ws) => [ws, ws.deserializeAttachment() as Peer]);
	}

	#joined(): [WebSocket, Peer][] {
		return this.#peers().filter(([, p]) => p.joined);
	}

	#send(ws: WebSocket, message: unknown): void {
		try {
			ws.send(JSON.stringify(message));
		} catch {}
	}

	#broadcast(message: unknown, except?: WebSocket): void {
		for (let [ws] of this.#joined()) if (ws !== except) this.#send(ws, message);
	}

	#host(): string | null {
		return this.#joined().find(([, p]) => p.host)?.[1].id ?? null;
	}

	#set(ws: WebSocket, peer: Peer): void {
		ws.serializeAttachment(peer);
	}

	async #turn(): Promise<unknown> {
		if (!this.env.TURN_KEY_ID || !this.env.TURN_KEY_TOKEN) return [];
		this.#ice ??= await this.ctx.storage.get<Ice>("ice");
		if (this.#ice && this.#ice.until > Date.now()) return this.#ice.servers;
		let res = await fetch(
			`https://rtc.live.cloudflare.com/v1/turn/keys/${this.env.TURN_KEY_ID}/credentials/generate-ice-servers`,
			{
				method: "POST",
				headers: {
					authorization: `Bearer ${this.env.TURN_KEY_TOKEN}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({ ttl: 86400 }),
			},
		).catch(() => undefined);
		let data: unknown = res?.ok
			? await res.json().catch(() => undefined)
			: undefined;
		if (typeof data !== "object" || data === null || !("iceServers" in data))
			return [];
		this.#ice = { servers: data.iceServers, until: Date.now() + 3600_000 };
		await this.ctx.storage.put("ice", this.#ice);
		return this.#ice.servers;
	}

	#relay: { day: string; bytes: number; saved: number } | undefined;

	/**
	 * Counts relayed bytes against the daily budget in memory, and saves the
	 * count every MiB.
	 */
	#charge(bytes: number): boolean {
		let day = new Date().toISOString().slice(0, 10);
		if (this.#relay?.day !== day) {
			let row = this.ctx.storage.sql
				.exec<{ bytes: number }>("SELECT bytes FROM relay WHERE day = ?1", day)
				.toArray()[0];
			this.#relay = { day, bytes: row?.bytes ?? 0, saved: row?.bytes ?? 0 };
		}
		let relay = this.#relay;
		let cap = SIZES[this.#size].relayPerDay;
		if (relay.bytes + bytes > cap) {
			if (!this.#warned) {
				this.#warned = true;
				this.#broadcast({
					t: "notice",
					code: "relay",
					message: NOTICES.relay(Math.round(cap / 1024 ** 2)),
				});
			}
			return false;
		}
		relay.bytes += bytes;
		if (relay.bytes - relay.saved >= FLUSH_BYTES) {
			this.ctx.storage.sql.exec(
				"INSERT INTO relay (day, bytes) VALUES (?1, ?2) ON CONFLICT (day) DO UPDATE SET bytes = excluded.bytes",
				day,
				relay.bytes,
			);
			relay.saved = relay.bytes;
		}
		return true;
	}

	async #join(ws: WebSocket, peer: Peer, message: Message): Promise<void> {
		let id = await this.ctx.storage.get<string>("id");
		let proof = typeof message.proof === "string" ? message.proof : "";
		if (
			!id ||
			!/^[0-9a-f]{64}$/.test(proof) ||
			(await auth.sha256(proof)) !== id
		)
			return ws.close(4003, "wrong room proof");
		let peers = SIZES[this.#size].peers;
		if (this.#joined().length >= peers)
			return ws.close(4029, NOTICES.full(peers));
		let name =
			typeof message.name === "string" ? message.name.slice(0, 40) : "guest";
		let runs = message.runs !== false;
		let joined: Peer = { ...peer, name, runs, joined: true };
		this.#set(ws, joined);
		let others = this.#joined()
			.filter(([other]) => other !== ws)
			.map(([, p]) => ({ id: p.id, name: p.name, host: p.host, runs: p.runs }));
		this.#send(ws, {
			t: "welcome",
			you: joined.id,
			peers: others,
			host: this.#host(),
			ice: await this.#turn(),
			limits: {
				peers,
				closes:
					this.#ends === undefined
						? undefined
						: new Date(this.#ends).toISOString(),
			},
		});
		this.#broadcast(
			{ t: "peer", peer: { id: joined.id, name, host: false, runs } },
			ws,
		);
		await this.ctx.storage.setAlarm(Date.now() + IDLE);
	}

	override async webSocketMessage(
		ws: WebSocket,
		message: ArrayBuffer | string,
	): Promise<void> {
		let peer = ws.deserializeAttachment() as Peer;
		if (typeof message !== "string") {
			if (!peer.joined || message.byteLength < 8) return;
			let to = new TextDecoder().decode(message.slice(0, 8));
			let target = this.#joined().find(([, p]) => p.id === to)?.[0];
			if (!target || !this.#charge(message.byteLength)) return;
			let out = new Uint8Array(message.byteLength);
			out.set(new TextEncoder().encode(peer.id));
			out.set(new Uint8Array(message, 8), 8);
			target.send(out);
			return;
		}
		let msg = parse(message);
		if (!msg) return;
		if (!peer.joined) {
			if (msg.t === "join") return this.#join(ws, peer, msg);
			return ws.close(4001, "join first");
		}
		if (msg.t === "signal" && typeof msg.to === "string" && PEER.test(msg.to)) {
			let size = message.length;
			let target = this.#joined().find(([, p]) => p.id === msg.to)?.[0];
			if (target && size <= MAX_SIGNAL && this.#charge(size))
				this.#send(target, { t: "signal", from: peer.id, data: msg.data });
		} else if (msg.t === "claim") {
			if (this.#host() !== null)
				return this.#send(ws, { t: "host", id: this.#host() });
			this.#set(ws, { ...peer, host: true });
			this.#broadcast({ t: "host", id: peer.id });
		} else if (msg.t === "handoff" && peer.host && typeof msg.to === "string") {
			let target = this.#joined().find(([, p]) => p.id === msg.to);
			if (!target) return;
			this.#set(ws, { ...peer, host: false });
			this.#set(target[0], { ...target[1], host: true });
			this.#broadcast({ t: "host", id: target[1].id });
		}
	}

	override async webSocketClose(
		ws: WebSocket,
		code: number,
		reason: string,
	): Promise<void> {
		let peer = ws.deserializeAttachment() as Peer;
		try {
			ws.close(
				code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)
					? code
					: 1000,
				reason,
			);
		} catch {}
		if (!peer.joined) return;
		this.#broadcast({ t: "left", id: peer.id }, ws);
		if (peer.host) this.#broadcast({ t: "host", id: null }, ws);
	}

	override async alarm(): Promise<void> {
		if (this.#ends !== undefined && Date.now() >= this.#ends) {
			for (let ws of this.ctx.getWebSockets()) {
				try {
					ws.close(EXPIRED, NOTICES.closed);
				} catch {}
			}
			await this.ctx.storage.deleteAll();
			return;
		}
		if (this.ctx.getWebSockets().length > 0) {
			await this.ctx.storage.setAlarm(Date.now() + IDLE);
			return;
		}
		await this.ctx.storage.deleteAll();
	}
}
