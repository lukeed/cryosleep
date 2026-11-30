import * as ext from "./extension";
import * as packet from "./packet";
import { Extension, Kind, Reason, Type } from "./packet";

import type { Packet } from "./packet";

export { Reason } from "./packet";

/** The WebSocket subprotocol a v2 client asks for. */
const PROTOCOL = "wisp-v2";
const MAX_DATA = 64 * 1024;

export type Options = {
	/**
	 * The protocol version to ask for. A v2 client falls back to v1 when the
	 * server does not speak v2. @default 2
	 */
	version?: 1 | 2;
	/** Credentials for a server that asks for them (Wisp v2 only). */
	auth?: Options.Auth;
	/** A WebSocket implementation, for runtimes without a global one. */
	WebSocket?: typeof WebSocket;
};

export namespace Options {
	export type Auth =
		{ user: string; password: string } | { user: string; key: CryptoKeyPair };
}

/** A connection to a Wisp server, which carries many streams. */
export type Client = {
	/** The protocol version in use. */
	version: 1 | 2;
	/** The server's message of the day, if it sent one. */
	motd: string | undefined;
	/**
	 * What the server agreed to: UDP streams, and a CONTINUE when a stream's
	 * connection opens.
	 */
	features: { udp: boolean; confirm: boolean };
	/** The user the server accepted, when the client authenticated. */
	user: string | undefined;
	/** Opens a TCP stream to `host:port`. */
	tcp(host: string, port: number): Client.Stream;
	/** Opens a UDP flow to `host:port`. Each `send` is one datagram. */
	udp(host: string, port: number): Client.Datagrams;
	close(): void;
	readonly closed: Promise<void>;
};

export namespace Client {
	export type Stream = {
		id: number;
		/**
		 * Bytes from the remote end. It ends when the stream closes normally and
		 * errors with a `WispError` otherwise.
		 */
		readable: ReadableStream<Uint8Array>;
		/**
		 * Bytes to the remote end, paced by the server's buffer. Closing it sends
		 * nothing: Wisp has no half-close.
		 */
		writable: WritableStream<Uint8Array>;
		/**
		 * Resolves when the server confirms the connection (or at once, without
		 * that extension); rejects when it fails.
		 */
		opened: Promise<void>;
		/** The close reason, once the stream is closed. */
		closed: Promise<number>;
		close(reason?: number): void;
	};

	export type Datagrams = {
		id: number;
		readable: ReadableStream<Uint8Array>;
		send(data: Uint8Array): void;
		closed: Promise<number>;
		close(reason?: number): void;
	};
}

/**
 * A stream or session that the other side closed with a reason other than a
 * normal close.
 */
export class WispError extends Error {
	reason: number;
	constructor(reason: number, message?: string) {
		super(
			message ??
				`Wisp closed with reason 0x${reason.toString(16).padStart(2, "0")}`,
		);
		this.name = "WispError";
		this.reason = reason;
	}
}

type Entry = {
	credit: number;
	wake: (() => void) | undefined;
	push(data: Uint8Array): void;
	continued(buffer: number): void;
	end(reason: number): void;
};

class Unopened extends Error {}

async function sha256(data: ArrayBuffer): Promise<Uint8Array> {
	return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

async function answer(
	info: Packet.Info,
	auth: Options.Auth | undefined,
): Promise<Packet.Extension[] | number> {
	let theirs = ext.index(info.extensions);
	let out: Packet.Extension[] = [];
	for (let id of [Extension.Udp, Extension.Confirm, Extension.Motd])
		if (theirs.has(id)) out.push(ext.flag(id));
	let password = theirs.get(Extension.Password);
	let key = theirs.get(Extension.Key);
	let challenge = key && ext.readChallenge(key);
	let required = password?.[0] === 1 || challenge?.required === true;
	if (auth && "password" in auth && password) out.push(ext.credentials(auth));
	else if (
		auth &&
		"key" in auth &&
		challenge &&
		challenge.algorithms & ext.ED25519
	) {
		let raw = await crypto.subtle.exportKey("raw", auth.key.publicKey);
		if (!(raw instanceof ArrayBuffer))
			throw new TypeError("The public key does not export as raw bytes");
		let signature = await crypto.subtle.sign(
			"Ed25519",
			auth.key.privateKey,
			challenge.challenge.slice(),
		);
		out.push(
			ext.signed({
				user: auth.user,
				algorithm: ext.ED25519,
				hash: await sha256(raw),
				signature: new Uint8Array(signature),
			}),
		);
	} else if (required) return Reason.AuthRequired;
	return out;
}

function attempt(
	url: string | URL,
	version: 1 | 2,
	options: Options,
): Promise<Client> {
	let Socket = options.WebSocket ?? WebSocket;
	let href = String(url);
	let ws = version === 2 ? new Socket(href, PROTOCOL) : new Socket(href);
	ws.binaryType = "arraybuffer";
	let { promise, resolve, reject } = Promise.withResolvers<Client>();
	let { promise: closed, resolve: finish } = Promise.withResolvers<void>();
	let streams = new Map<number, Entry>();
	let state: "connecting" | "hello" | "open" | "closed" = "connecting";
	let opened = false;
	let info: Packet.Info | undefined;
	let buffer = 0;
	let counter = 0;
	let inbox = Promise.resolve();

	let send = (p: Packet) => {
		if (ws.readyState === ws.OPEN) ws.send(packet.encode(p));
	};

	let fail = (err: Error) => {
		if (state === "closed") return;
		state = "closed";
		reject(err);
		ws.close(1000);
	};

	let next = () => {
		do counter = counter >= 0xffff_ffff ? 1 : counter + 1;
		while (streams.has(counter));
		return counter;
	};

	let add = (type: Type, host: string, port: number, entry: Entry) => {
		if (state !== "open") throw new Error("The Wisp connection is closed");
		let id = next();
		streams.set(id, entry);
		send({ kind: Kind.Connect, stream: id, type, port, host });
		return id;
	};

	let features = { udp: false, confirm: false };
	let client: Client = {
		version,
		motd: undefined,
		features,
		user: undefined,
		tcp(host, port) {
			let controller!: ReadableStreamDefaultController<Uint8Array>;
			let readable = new ReadableStream<Uint8Array>({
				start: (c) => void (controller = c),
				cancel: () => close(Reason.Voluntary),
			});
			let open = Promise.withResolvers<void>();
			open.promise.catch(() => {});
			let settled = Promise.withResolvers<number>();
			let done = false;
			let entry: Entry = {
				credit: buffer,
				wake: undefined,
				push: (data) => controller.enqueue(data),
				continued(n) {
					entry.credit = n;
					open.resolve();
					entry.wake?.();
				},
				end(reason) {
					if (done) return;
					done = true;
					streams.delete(id);
					try {
						if (reason === Reason.Voluntary) controller.close();
						else controller.error(new WispError(reason));
					} catch {}
					open.reject(new WispError(reason));
					entry.wake?.();
					settled.resolve(reason);
				},
			};
			let id = add(Type.Tcp, host, port, entry);
			if (!features.confirm) open.resolve();
			let close = (reason: number = Reason.Voluntary) => {
				if (done) return;
				send({ kind: Kind.Close, stream: id, reason });
				entry.end(reason);
			};
			let writable = new WritableStream<Uint8Array>({
				async write(chunk) {
					for (let at = 0; at < chunk.length; at += MAX_DATA) {
						while (entry.credit <= 0 && !done)
							await new Promise<void>((r) => void (entry.wake = r));
						if (done)
							throw new WispError(Reason.Voluntary, "The stream is closed");
						entry.credit--;
						send({
							kind: Kind.Data,
							stream: id,
							data: chunk.subarray(at, at + MAX_DATA),
						});
					}
				},
				abort: () => close(Reason.Voluntary),
			});
			return {
				id,
				readable,
				writable,
				opened: open.promise,
				closed: settled.promise,
				close,
			};
		},
		udp(host, port) {
			let controller!: ReadableStreamDefaultController<Uint8Array>;
			let readable = new ReadableStream<Uint8Array>({
				start: (c) => void (controller = c),
				cancel: () => close(Reason.Voluntary),
			});
			let settled = Promise.withResolvers<number>();
			let done = false;
			let entry: Entry = {
				credit: 0,
				wake: undefined,
				push: (data) => controller.enqueue(data),
				continued() {},
				end(reason) {
					if (done) return;
					done = true;
					streams.delete(id);
					try {
						if (reason === Reason.Voluntary) controller.close();
						else controller.error(new WispError(reason));
					} catch {}
					settled.resolve(reason);
				},
			};
			let id = add(Type.Udp, host, port, entry);
			let close = (reason: number = Reason.Voluntary) => {
				if (done) return;
				send({ kind: Kind.Close, stream: id, reason });
				entry.end(reason);
			};
			return {
				id,
				readable,
				send: (data) =>
					void (!done && send({ kind: Kind.Data, stream: id, data })),
				closed: settled.promise,
				close,
			};
		},
		close: () => ws.close(1000),
		closed,
	};

	let handle = async (p: Packet) => {
		if (state === "open") {
			let entry = streams.get(p.stream);
			if (!entry) return;
			if (p.kind === Kind.Data) entry.push(p.data);
			else if (p.kind === Kind.Continue) entry.continued(p.buffer);
			else if (p.kind === Kind.Close) entry.end(p.reason);
			return;
		}
		if (p.stream !== 0) return;
		if (p.kind === Kind.Close) return fail(new WispError(p.reason));
		if (p.kind === Kind.Info && version === 2 && state === "connecting") {
			if (p.major !== 2) {
				send({ kind: Kind.Close, stream: 0, reason: Reason.Incompatible });
				return fail(
					new WispError(
						Reason.Incompatible,
						`The server speaks Wisp ${p.major}`,
					),
				);
			}
			info = p;
			let mine = await answer(p, options.auth);
			if (typeof mine === "number") {
				send({ kind: Kind.Close, stream: 0, reason: mine });
				return fail(
					new WispError(mine, "The Wisp server requires authentication"),
				);
			}
			state = "hello";
			if (
				mine.some((e) => e.id === Extension.Password || e.id === Extension.Key)
			)
				client.user = options.auth?.user;
			return send({
				kind: Kind.Info,
				stream: 0,
				major: 2,
				minor: 0,
				extensions: mine,
			});
		}
		if (p.kind !== Kind.Continue) return;
		buffer = p.buffer;
		if (info) {
			let theirs = ext.index(info.extensions);
			features.udp = theirs.has(Extension.Udp);
			features.confirm = theirs.has(Extension.Confirm);
			let motd = theirs.get(Extension.Motd);
			client.motd = motd && ext.readMotd(motd);
		} else client.version = 1;
		state = "open";
		resolve(client);
	};

	ws.addEventListener("open", () => void (opened = true));
	ws.addEventListener("message", (e: MessageEvent) => {
		let p =
			e.data instanceof ArrayBuffer
				? packet.decode(new Uint8Array(e.data))
				: undefined;
		if (!p) return fail(new Error("The Wisp server sent a malformed packet"));
		inbox = inbox
			.then(() => handle(p))
			.catch((err) =>
				fail(err instanceof Error ? err : new Error(String(err))),
			);
	});
	ws.addEventListener("close", (e: CloseEvent) => {
		inbox = inbox.then(() => {
			if (state !== "open")
				fail(
					opened
						? new Error(`The Wisp server closed the connection (${e.code})`)
						: new Unopened(),
				);
			state = "closed";
			for (let entry of [...streams.values()]) entry.end(Reason.Network);
			finish();
		});
	});
	return promise;
}

/**
 * Connects to a Wisp server, as v2 with a fallback to v1. Resolves once the
 * server is ready for streams.
 *
 * @example
 * 	let c = await wisp.connect("wss://example.com/wisp/");
 * 	let s = c.tcp("example.com", 80);
 */
export async function connect(
	url: string | URL,
	options: Options = {},
): Promise<Client> {
	let version = options.version ?? 2;
	try {
		return await attempt(url, version, options);
	} catch (err) {
		if (version === 2 && err instanceof Unopened)
			return attempt(url, 1, options);
		throw err;
	}
}
