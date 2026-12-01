import { isKey } from "@cryosleep/pod/key";

import * as crypt from "./crypt";
import * as peer from "./peer";
import * as signal from "./signal";

import type { Peer } from "./peer";
import type { Closed, Event, Limits, PeerInfo, Signaling } from "./signal";

const API = "https://api.cryosleep.dev";
const WEB = "https://cryosleep.dev";

export type Options = {
	/** @default "https://api.cryosleep.dev" */
	api?: string;
	/** @default "https://cryosleep.dev" */
	web?: string;
	name?: string;
	/**
	 * Whether this peer can run a machine, so others may hand it one. @default
	 * true
	 */
	runs?: boolean;
	/** A user access token; rooms can also be opened anonymously with `turnstile`. */
	token?: string;
	turnstile?: string;
	relay?: peer.Options["relay"];
	fetch?: typeof fetch;
	WebSocket?: typeof WebSocket;
	RTCPeerConnection?: typeof RTCPeerConnection;
};

export type Room = {
	you: string;
	/** The room secret: also the key that encrypts pods moving between peers. */
	secret: string;
	link: string;
	peers(): PeerInfo[];
	host(): string | null;
	watch(listener: (event: Event) => void): void;
	peer(id: string): Peer;
	claim(): void;
	handoff(to: string): void;
	close(): void;
	/** What the room allows: how many people, and when a free room closes. */
	limits: Limits;
	/** Resolves when the room closes this connection, with why. */
	readonly closed: Promise<Closed>;
};

async function hex(text: string): Promise<string> {
	let digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(text),
	);
	return [...new Uint8Array(digest)]
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

/**
 * The secret in a room link, or `undefined` when it is not one.
 *
 * @example
 * 	bridge.parse("https://cryosleep.dev/r#AGE-SECRET-KEY-1...");
 */
export function parse(link: string): string | undefined {
	try {
		var url = new URL(link);
	} catch {
		return;
	}
	let secret = decodeURIComponent(url.hash.slice(1));
	return url.pathname === "/r" && isKey(secret) ? secret : undefined;
}

/**
 * Joins the room of `secret`.
 *
 * @example
 * 	let room = await bridge.join(bridge.parse(location.href)!, {
 * 		name: "bob",
 * 	});
 */
export async function join(
	secret: string,
	options: Options = {},
): Promise<Room> {
	let { api = API, web = WEB } = options;
	let proof = await hex(secret);
	let id = await hex(proof);
	let certificate =
		options.relay === "always"
			? undefined
			: await peer.certificate(options.RTCPeerConnection);
	let s: Signaling = await signal.connect(
		`${api.replace(/^http/, "ws")}/api/rooms/${id}/ws`,
		proof,
		{ name: options.name ?? "guest", runs: options.runs ?? true },
		options.WebSocket,
	);
	let keys = await crypt.derive(secret);
	let order = crypt.queue();
	let peers = new Map<string, Peer>();
	let listeners: ((e: Event) => void)[] = [];

	let wire: peer.Wire = {
		you: s.you,
		signal: (to, payload) =>
			void order(`signal>${to}`, async () =>
				s.send({
					t: "signal",
					to,
					data: { payload, mac: await crypt.sign(keys, s.you, to, payload) },
				}),
			),
		relay: (to, lane, data) =>
			void order(`relay>${to}#${lane}`, async () =>
				s.relay(to, lane, await crypt.seal(keys, s.you, to, lane, data)),
			),
		drain: (to, lane) => order(`relay>${to}#${lane}`, () => s.drain()),
	};

	let get = (pid: string): Peer => {
		let existing = peers.get(pid);
		if (existing) return existing;
		let made = peer.connect(wire, pid, {
			ice: s.ice,
			relay: options.relay,
			certificate,
			RTCPeerConnection: options.RTCPeerConnection,
		});
		peers.set(pid, made);
		return made;
	};

	s.on((event) => {
		if (event.t === "signal") {
			let data = event.data;
			let payload =
				typeof data === "object" && data !== null && "payload" in data
					? data.payload
					: undefined;
			let mac =
				typeof data === "object" && data !== null && "mac" in data
					? data.mac
					: undefined;
			void order(`signal<${event.from}`, async () => {
				if (await crypt.check(keys, event.from, s.you, payload, mac))
					await get(event.from).signal(payload);
			});
			return;
		}
		if (event.t === "left") {
			peers.get(event.id)?.close();
			peers.delete(event.id);
		}
		for (let fn of listeners) fn(event);
	});
	s.onRelay(
		(from, lane, data) =>
			void order(`relay<${from}#${lane}`, async () => {
				let plain = await crypt.open(keys, from, s.you, lane, data);
				if (plain) get(from).relay(lane, plain);
			}),
	);

	return {
		you: s.you,
		secret,
		link: `${web}/r#${secret}`,
		peers: () => [...s.peers.values()],
		host: () => s.host,
		watch: (fn) => listeners.push(fn),
		peer: get,
		claim: () => s.send({ t: "claim" }),
		handoff: (to) => s.send({ t: "handoff", to }),
		close() {
			for (let p of peers.values()) p.close();
			s.close();
		},
		limits: s.limits,
		closed: s.closed,
	};
}

/**
 * Opens a new room and joins it. Share `room.link` to invite others.
 *
 * @example
 * 	let room = await bridge.create({ token, name: "alice" });
 */
export async function create(options: Options = {}): Promise<Room> {
	let pod = await import("@cryosleep/pod");
	let secret = await pod.key();
	let id = await hex(await hex(secret));
	let headers: Record<string, string> = { "content-type": "application/json" };
	if (options.token) headers.authorization = `Bearer ${options.token}`;
	if (options.turnstile) headers["cf-turnstile-response"] = options.turnstile;
	let go = options.fetch ?? fetch;
	let res = await go(`${options.api ?? API}/api/rooms`, {
		method: "POST",
		body: JSON.stringify({ id }),
		headers,
	});
	if (!res.ok) {
		let body: unknown = await res.json().catch(() => undefined);
		let details =
			typeof body === "object" && body !== null && !Array.isArray(body)
				? (body as Record<string, unknown>)
				: {};
		throw Object.assign(
			new Error(
				typeof details.error === "string" ? details.error : res.statusText,
			),
			{
				status: res.status,
				code: typeof details.code === "string" ? details.code : undefined,
				details,
			},
		);
	}
	return join(secret, options);
}
