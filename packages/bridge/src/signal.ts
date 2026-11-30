export type PeerInfo = {
	id: string;
	name: string;
	/** Whether the peer can run a machine, so it can take one in a hand-off. */
	runs: boolean;
};

export type Event =
	| { t: "peer"; peer: PeerInfo }
	| { t: "left"; id: string }
	| { t: "host"; id: string | null }
	| { t: "signal"; from: string; data: unknown }
	/** The room stopped something for a limit, and says why. */
	| { t: "notice"; code: string; message: string };

/** What a room allows. */
export type Limits = {
	peers: number;
	/** When a free room closes, as an ISO time. */
	closes: string | undefined;
};

/** Why the room closed a connection: its WebSocket code and reason. */
export type Closed = { code: number; reason: string };

export type Signaling = {
	you: string;
	ice: RTCIceServer[];
	peers: Map<string, PeerInfo>;
	host: string | null;
	send(message: Record<string, unknown>): void;
	/** Sends bytes to `to` through the room server, on lane `lane`. */
	relay(to: string, lane: number, data: Uint8Array): void;
	/** Resolves once the socket has sent most of what it buffered. */
	drain(): Promise<void>;
	on(listener: (event: Event) => void): void;
	onRelay(
		listener: (from: string, lane: number, data: Uint8Array) => void,
	): void;
	close(): void;
	limits: Limits;
	readonly closed: Promise<Closed>;
};

const HIGH_WATER = 4 * 1024 * 1024;
const DRAIN_POLL = 20;

function record(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null
		? (value as Record<string, unknown>)
		: undefined;
}

/**
 * Joins a room's WebSocket with `proof` (sha256 of the secret) and waits for
 * the welcome.
 *
 * @example
 * 	let s = await signal.connect(url, proof, { name: "alice", runs: true });
 */
function limits(value: unknown): Limits {
	let r = record(value);
	return {
		peers: typeof r?.peers === "number" ? r.peers : 16,
		closes: typeof r?.closes === "string" ? r.closes : undefined,
	};
}

function info(id: string, r: Record<string, unknown>): PeerInfo {
	return { id, name: String(r.name ?? ""), runs: r.runs !== false };
}

export function connect(
	url: string,
	proof: string,
	me: { name: string; runs: boolean },
	Socket: typeof WebSocket = WebSocket,
): Promise<Signaling> {
	let ws = new Socket(url);
	ws.binaryType = "arraybuffer";
	let listeners: ((e: Event) => void)[] = [];
	let relays: ((from: string, lane: number, data: Uint8Array) => void)[] = [];
	let { promise: closed, resolve: close } = Promise.withResolvers<Closed>();
	let { promise, resolve, reject } = Promise.withResolvers<Signaling>();
	let encoder = new TextEncoder();
	let decoder = new TextDecoder();
	let self: Signaling | undefined;

	ws.addEventListener("open", () =>
		ws.send(JSON.stringify({ t: "join", proof, ...me })),
	);
	ws.addEventListener("close", (e) => {
		close({ code: e.code, reason: e.reason });
		reject(
			new Error(
				e.code >= 4000 && e.reason
					? e.reason
					: `The room closed the connection (${e.code}${e.reason ? ` ${e.reason}` : ""})`,
			),
		);
	});
	ws.addEventListener("message", (e) => {
		if (e.data instanceof ArrayBuffer) {
			let bytes = new Uint8Array(e.data);
			if (bytes.length < 9) return;
			let from = decoder.decode(bytes.subarray(0, 8));
			for (let fn of relays) fn(from, bytes[8]!, bytes.subarray(9));
			return;
		}
		let msg = record(JSON.parse(String(e.data)));
		if (!msg) return;
		if (msg.t === "welcome" && !self) {
			let peers = new Map<string, PeerInfo>();
			for (let p of Array.isArray(msg.peers) ? msg.peers : []) {
				let r = record(p);
				if (typeof r?.id === "string") peers.set(r.id, info(r.id, r));
			}
			self = {
				you: String(msg.you),
				ice: Array.isArray(msg.ice) ? msg.ice : [],
				peers,
				host: typeof msg.host === "string" ? msg.host : null,
				limits: limits(msg.limits),
				send: (m) => ws.send(JSON.stringify(m)),
				relay(to, lane, data) {
					let out = new Uint8Array(9 + data.length);
					out.set(encoder.encode(to));
					out[8] = lane;
					out.set(data, 9);
					ws.send(out);
				},
				async drain() {
					while (ws.readyState === ws.OPEN && ws.bufferedAmount > HIGH_WATER)
						await new Promise((r) => setTimeout(r, DRAIN_POLL));
				},
				on: (fn) => listeners.push(fn),
				onRelay: (fn) => relays.push(fn),
				close: () => ws.close(1000, "bye"),
				closed,
			};
			resolve(self);
			return;
		}
		if (!self) return;
		let event: Event | undefined;
		let peer = record(msg.peer);
		if (msg.t === "peer" && typeof peer?.id === "string") {
			event = { t: "peer", peer: info(peer.id, peer) };
			self.peers.set(peer.id, event.peer);
		} else if (msg.t === "left" && typeof msg.id === "string") {
			event = { t: "left", id: msg.id };
			self.peers.delete(msg.id);
		} else if (msg.t === "host") {
			event = { t: "host", id: typeof msg.id === "string" ? msg.id : null };
			self.host = event.id;
		} else if (msg.t === "signal" && typeof msg.from === "string")
			event = { t: "signal", from: msg.from, data: msg.data };
		else if (msg.t === "notice" && typeof msg.message === "string")
			event = {
				t: "notice",
				code: String(msg.code ?? ""),
				message: msg.message,
			};
		if (event) for (let fn of listeners) fn(event);
	});
	return promise;
}
