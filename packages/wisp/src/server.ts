import * as address from "./address";
import * as ext from "./extension";
import * as packet from "./packet";
import { Extension, Kind, Reason, Type } from "./packet";

import type { Packet } from "./packet";

export { isLocal, isPublic } from "./address";

/** Where a client wants a stream to go. */
export type Target = { type: "tcp" | "udp"; host: string; port: number };

/**
 * One open TCP connection, as web streams. `cloudflare:sockets` sockets fit as
 * they are.
 */
export type Conn = {
	readable: ReadableStream<Uint8Array>;
	writable: WritableStream<Uint8Array>;
	close(): void;
};

/** One UDP flow to a single host and port. */
export type Datagrams = {
	readable: ReadableStream<Uint8Array>;
	send(data: Uint8Array): void;
	close(): void;
};

/**
 * How a runtime opens sockets. It throws an error with a `code` (like
 * `ECONNREFUSED`) or a Wisp `reason` when it cannot.
 */
export type Dialer = {
	tcp(target: Target, options: Dialer.Options): Promise<Conn>;
	udp?(target: Target, options: Dialer.Options): Promise<Datagrams>;
};

export namespace Dialer {
	export type Options = {
		/** Connect to loopback, private and link-local addresses too. */
		local: boolean;
		signal: AbortSignal;
	};
}

/** The WebSocket a session talks over, as the runtime adapter sees it. */
export type Socket = {
	send(data: Uint8Array<ArrayBuffer>): void;
	close(code?: number, reason?: string): void;
	/**
	 * A promise while the socket has too much queued, `undefined` when it can
	 * take more. The session checks it before each DATA it sends.
	 */
	ready?(): Promise<void> | undefined;
};

/**
 * What the hooks know about a session: the upgrade request, and the user once
 * authenticated.
 */
export type Meta<R> = { request: R; user: string | undefined };

export type Options<R> = {
	/**
	 * Whether a stream may open. Return `true`, `false` (closes with
	 * `Reason.Blocked`) or a close reason.
	 *
	 * @default only public addresses (see `local`)
	 */
	allow?(
		target: Target,
		meta: Meta<R>,
	): boolean | number | Promise<boolean | number>;
	/** Offers Wisp v2 authentication. Without it, any client may connect. */
	auth?: Options.Auth<R>;
	/** A message for clients to show, such as limits. */
	motd?: string;
	/**
	 * DATA packets buffered per TCP stream before the client must wait for a
	 * CONTINUE. @default 128
	 */
	buffer?: number;
	/** Streams open at once in one session. @default 128 */
	streams?: number;
	/** How long a connection may take to open, in ms. @default 10000 */
	timeout?: number;
	/** Carry UDP streams when the dialer can. @default true */
	udp?: boolean;
	/**
	 * Allow loopback, private and link-local destinations. Only for trusted
	 * clients. @default false
	 */
	local?: boolean;
	/**
	 * Counts bytes through a stream. Return `false` to close the stream with
	 * `Reason.Throttled`.
	 */
	meter?(bytes: number, direction: "up" | "down", meta: Meta<R>): boolean;
	/** Called once when the session ends, to save what `meter` counted. */
	end?(meta: Meta<R>): void;
};

export namespace Options {
	export type Auth<R> = {
		/** Refuse clients that do not authenticate. @default true */
		required?: boolean;
		/** Checks a user name and password. */
		password?(
			user: string,
			password: string,
			request: R,
		): boolean | Promise<boolean>;
		/**
		 * The Ed25519 public key of `user` whose raw bytes hash (SHA-256) to
		 * `hash`, if any.
		 */
		key?(
			user: string,
			hash: Uint8Array,
			request: R,
		): CryptoKey | undefined | Promise<CryptoKey | undefined>;
	};
}

/** A Wisp server: give it each WebSocket that connects. */
export type Server<R> = {
	/**
	 * Runs a session over `socket`. `v2` is whether the client asked for a
	 * WebSocket subprotocol.
	 */
	accept(socket: Socket, how: { v2: boolean; request: R }): Session;
};

/**
 * One client's WebSocket. Feed it every binary message, and close it when the
 * WebSocket closes.
 */
export type Session = {
	receive(data: Uint8Array): void;
	close(): void;
	readonly closed: Promise<void>;
};

const MAX_DATA = 64 * 1024;

type Tcp = {
	type: "tcp";
	conn: Conn | undefined;
	queue: Uint8Array[];
	writing: boolean;
	written: number;
	done: boolean;
	abort: AbortController;
};

type Udp = {
	type: "udp";
	dgram: Datagrams | undefined;
	early: Uint8Array[];
	done: boolean;
	abort: AbortController;
};

type Stream = Tcp | Udp;

function reasonOf(err: unknown): number {
	if (typeof err !== "object" || err === null) return Reason.Unreachable;
	if ("reason" in err && typeof err.reason === "number") return err.reason;
	let code = "code" in err ? String(err.code) : "";
	if (code === "ECONNREFUSED") return Reason.Refused;
	if (code === "ETIMEDOUT" || code === "ABORT_ERR") return Reason.Timeout;
	if (code === "ECONNRESET" || code === "EPIPE") return Reason.Network;
	return Reason.Unreachable;
}

/**
 * A Wisp v2 server with v1 fallback, over any WebSocket and any way of opening
 * sockets. Runtime adapters (`/bun`, `/node`, `/workers`) wrap this.
 *
 * @example
 * 	let server = wisp.create(dialer, { motd: "hi" });
 * 	let s = server.accept(socket, { v2: true, request });
 */
export function create<R>(dialer: Dialer, options: Options<R> = {}): Server<R> {
	let {
		buffer = 128,
		streams: most = 128,
		timeout = 10_000,
		local = false,
		auth,
		motd,
	} = options;
	let udp = options.udp !== false && dialer.udp !== undefined;
	/** A CONTINUE resets a client's credit while its last grant may be in flight. */
	let ceiling = 2 * buffer;
	let credit = (s: Tcp) => Math.max(0, buffer - s.queue.length);
	let allow =
		options.allow ?? ((t: Target) => local || !address.isLocal(t.host));

	return {
		accept(socket, how) {
			let meta: Meta<R> = { request: how.request, user: undefined };
			let streams = new Map<number, Stream>();
			let state: "hello" | "open" | "closed" = how.v2 ? "hello" : "open";
			let agreed = new Set<number>();
			let nonce = new Uint8Array(64);
			let inbox = Promise.resolve();
			let { promise: closed, resolve: finish } = Promise.withResolvers<void>();

			let send = (p: Packet) => {
				if (state !== "closed") socket.send(packet.encode(p));
			};

			let end = (id: number, s: Stream, reason: number, tell = true) => {
				if (s.done) return;
				s.done = true;
				streams.delete(id);
				s.abort.abort();
				if (s.type === "tcp") s.conn?.close();
				else s.dgram?.close();
				if (tell) send({ kind: Kind.Close, stream: id, reason });
			};

			let shut = (reason?: number) => {
				if (state === "closed") return;
				if (reason !== undefined) send({ kind: Kind.Close, stream: 0, reason });
				state = "closed";
				for (let [id, s] of streams) end(id, s, Reason.Unknown, false);
				socket.close(1000);
				options.end?.(meta);
				finish();
			};

			let pump = async (
				id: number,
				s: Stream,
				from: ReadableStream<Uint8Array>,
			) => {
				let reader = from.getReader();
				try {
					for (let r = await reader.read(); !r.done; r = await reader.read()) {
						if (s.done) return;
						if (options.meter && !options.meter(r.value.length, "down", meta))
							return end(id, s, Reason.Throttled);
						for (let at = 0; at < r.value.length; at += MAX_DATA) {
							let wait = socket.ready?.();
							if (wait) await wait;
							if (s.done) return;
							send({
								kind: Kind.Data,
								stream: id,
								data: r.value.subarray(at, at + MAX_DATA),
							});
						}
					}
					end(id, s, Reason.Voluntary);
				} catch {
					end(id, s, Reason.Network);
				} finally {
					reader.releaseLock();
				}
			};

			let drain = async (id: number, s: Tcp) => {
				if (s.writing || !s.conn) return;
				s.writing = true;
				let writer = s.conn.writable.getWriter();
				try {
					while (s.queue.length && !s.done) {
						await writer.write(s.queue.shift()!);
						s.written++;
						if (s.written >= buffer / 2) {
							s.written = 0;
							send({
								kind: Kind.Continue,
								stream: id,
								buffer: credit(s),
							});
						}
					}
				} catch {
					end(id, s, Reason.Network);
				} finally {
					writer.releaseLock();
					s.writing = false;
				}
			};

			let open = async (p: Packet.Connect) => {
				let id = p.stream;
				if (id === 0 || streams.has(id) || p.port === 0 || !p.host)
					return send({ kind: Kind.Close, stream: id, reason: Reason.Invalid });
				if (streams.size >= most)
					return send({
						kind: Kind.Close,
						stream: id,
						reason: Reason.Throttled,
					});
				let isUdp = p.type === Type.Udp;
				if (isUdp && (!udp || (how.v2 && !agreed.has(Extension.Udp))))
					return send({ kind: Kind.Close, stream: id, reason: Reason.Invalid });
				let target: Target = {
					type: isUdp ? "udp" : "tcp",
					host: p.host,
					port: p.port,
				};
				let abort = new AbortController();
				let s: Stream = isUdp
					? { type: "udp", dgram: undefined, early: [], done: false, abort }
					: {
							type: "tcp",
							conn: undefined,
							queue: [],
							writing: false,
							written: 0,
							done: false,
							abort,
						};
				streams.set(id, s);
				let timer = setTimeout(() => abort.abort(), timeout);
				try {
					let verdict = await allow(target, meta);
					if (verdict !== true)
						return end(id, s, verdict === false ? Reason.Blocked : verdict);
					let signal = abort.signal;
					if (s.type === "udp")
						s.dgram = await dialer.udp!(target, { local, signal });
					else s.conn = await dialer.tcp(target, { local, signal });
				} catch (err) {
					return end(
						id,
						s,
						abort.signal.aborted && !s.done ? Reason.Timeout : reasonOf(err),
					);
				} finally {
					clearTimeout(timer);
				}
				if (s.done) {
					if (s.type === "tcp") s.conn?.close();
					else s.dgram?.close();
					return;
				}
				if (s.type === "udp") {
					for (let d of s.early.splice(0)) s.dgram!.send(d);
					return void pump(id, s, s.dgram!.readable);
				}
				if (agreed.has(Extension.Confirm))
					send({
						kind: Kind.Continue,
						stream: id,
						buffer: credit(s),
					});
				void drain(id, s);
				void pump(id, s, s.conn!.readable);
			};

			let hello = async (p: Packet) => {
				if (p.kind === Kind.Close && p.stream === 0) return shut();
				if (p.kind !== Kind.Info || p.stream !== 0) return shut(Reason.Unknown);
				if (p.major !== 2) return shut(Reason.Incompatible);
				let theirs = ext.index(p.extensions);
				let mine = new Set<number>([
					Extension.Confirm,
					...(udp ? [Extension.Udp] : []),
					...(motd !== undefined ? [Extension.Motd] : []),
					...(auth?.password ? [Extension.Password] : []),
					...(auth?.key ? [Extension.Key] : []),
				]);
				for (let id of theirs.keys()) if (mine.has(id)) agreed.add(id);
				let given = theirs.get(Extension.Password);
				let signed = theirs.get(Extension.Key);
				if (auth?.password && given) {
					let c = ext.readCredentials(given);
					if (!c || !(await auth.password(c.user, c.password, how.request)))
						return shut(Reason.BadPassword);
					meta.user = c.user;
				} else if (auth?.key && signed) {
					let s = ext.readSigned(signed);
					let key =
						s && (s.algorithm & ext.ED25519) !== 0
							? await auth.key(s.user, s.hash, how.request)
							: undefined;
					if (!s || !key) return shut(Reason.BadSignature);
					let ok = await crypto.subtle
						.verify("Ed25519", key, s.signature.slice(), nonce)
						.catch(() => false);
					if (!ok) return shut(Reason.BadSignature);
					meta.user = s.user;
				} else if (auth && auth.required !== false)
					return shut(Reason.AuthRequired);
				if (state !== "hello") return;
				state = "open";
				send({ kind: Kind.Continue, stream: 0, buffer });
			};

			let handle = async (data: Uint8Array) => {
				let p = packet.decode(data);
				if (!p) return shut(Reason.Unknown);
				if (state === "hello") return hello(p);
				if (state !== "open") return;
				if (p.kind === Kind.Connect) return void open(p);
				if (p.kind === Kind.Close) {
					if (p.stream === 0) return shut();
					let s = streams.get(p.stream);
					return s && end(p.stream, s, p.reason, false);
				}
				if (p.kind !== Kind.Data) return;
				let s = streams.get(p.stream);
				if (!s || s.done) return;
				if (options.meter && !options.meter(p.data.length, "up", meta))
					return end(p.stream, s, Reason.Throttled);
				let copy = p.data.slice();
				if (s.type === "udp")
					return s.dgram ? s.dgram.send(copy) : void s.early.push(copy);
				if (s.queue.length >= ceiling)
					return end(p.stream, s, Reason.Throttled);
				s.queue.push(copy);
				void drain(p.stream, s);
			};

			if (!how.v2 && auth && auth.required !== false) {
				send({ kind: Kind.Close, stream: 0, reason: Reason.AuthRequired });
				state = "closed";
				socket.close(1000);
				finish();
			} else if (how.v2) {
				crypto.getRandomValues(nonce);
				let info: Packet.Extension[] = [ext.flag(Extension.Confirm)];
				if (udp) info.push(ext.flag(Extension.Udp));
				if (motd !== undefined) info.push(ext.motd(motd));
				let required = auth !== undefined && auth.required !== false;
				if (auth?.password) info.push(ext.password(required));
				if (auth?.key)
					info.push(
						ext.challenge({
							required,
							algorithms: ext.ED25519,
							challenge: nonce,
						}),
					);
				send({
					kind: Kind.Info,
					stream: 0,
					major: 2,
					minor: 0,
					extensions: info,
				});
			} else send({ kind: Kind.Continue, stream: 0, buffer });

			return {
				receive(data) {
					inbox = inbox
						.then(() => handle(data))
						.catch(() => shut(Reason.Unknown));
				},
				close: () => shut(),
				closed,
			};
		},
	};
}
