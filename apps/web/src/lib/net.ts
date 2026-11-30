import * as wisp from "@cryosleep/wisp";

import type { NetBackend, NetConnection, NetConnectionEvents } from "unkernel";

export type Options = {
	/** The Wisp server, eg `wss://tcp.cryosleep.dev/`. */
	url: string;
	/** An access token for the server, or `undefined` when signed out. */
	token(): Promise<string | undefined>;
	/** A DNS-over-HTTPS endpoint that answers `application/dns-json`. */
	doh: string;
	fetch?: typeof fetch;
	/**
	 * Whether the guest may reach out now. Checked at each lookup and connection. @default
	 * always
	 */
	allow?(): boolean;
	/** Hears each lookup, connection and transfer, to show what a machine does. */
	observe?(event: Event): void;
};

export type State = "blocked" | "allowed" | "failed";

/**
 * What the guest did. `name` is the DNS name an address came from, when it came
 * from a lookup.
 */
export type Event =
	| { type: "lookup"; name: string; state: State }
	| {
			type: "connect";
			host: string;
			name: string | undefined;
			port: number;
			state: State;
	  }
	| {
			type: "bytes";
			host: string;
			name: string | undefined;
			port: number;
			bytes: number;
	  };

/** Longest a DNS answer is reused, in seconds. */
const MAX_TTL = 300;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

type Answer = { type: number; data: string; TTL: number };

type Target = { host: string; name: string | undefined; port: number };

function isAnswer(value: unknown): value is Answer {
	return (
		typeof value === "object" &&
		value !== null &&
		"type" in value &&
		typeof value.type === "number" &&
		"data" in value &&
		typeof value.data === "string" &&
		"TTL" in value &&
		typeof value.TTL === "number"
	);
}

function error(err: unknown): Error {
	return err instanceof Error ? err : new Error(String(err));
}

function blocked(): Error {
	return Object.assign(new Error("The network is off"), { code: "ENOTFOUND" });
}

/**
 * A guest network over Wisp: TCP through `url`, DNS over HTTPS. One WebSocket
 * carries every connection; it opens with the first one and again after it
 * drops. `allow` can turn it off and on while the machine runs, and `observe`
 * hears everything the guest tries.
 *
 * @example
 * 	createKernel({
 * 		net: new NetStack({ backend: net.backend({ url, token, doh }) }),
 * 	});
 */
export function backend(options: Options): NetBackend {
	let go = options.fetch ?? fetch;
	let allow = options.allow ?? (() => true);
	let observe = options.observe ?? (() => {});
	let cache = new Map<string, { until: number; addresses: string[] }>();
	let names = new Map<string, string>();
	let current: Promise<wisp.Client> | undefined;

	let client = (): Promise<wisp.Client> => {
		if (current) return current;
		let made = (async () => {
			let token = await options.token();
			if (!token) throw new Error("Sign in to use the network");
			let c = await wisp.connect(options.url, {
				auth: { user: "cryosleep", password: token },
			});
			void c.closed.then(() => {
				if (current === made) current = undefined;
			});
			return c;
		})();
		made.catch(() => {
			if (current === made) current = undefined;
		});
		current = made;
		return made;
	};

	let resolve = async (name: string): Promise<string[]> => {
		let hit = cache.get(name);
		if (hit && hit.until > Date.now()) return hit.addresses;
		let url = `${options.doh}?name=${encodeURIComponent(name)}&type=A`;
		let res = await go(url, { headers: { accept: "application/dns-json" } });
		if (!res.ok) throw new Error(`DNS over HTTPS answered ${res.status}`);
		let body: unknown = await res.json();
		let status =
			typeof body === "object" && body !== null && "Status" in body
				? body.Status
				: undefined;
		let list =
			typeof body === "object" && body !== null && "Answer" in body
				? body.Answer
				: [];
		if (status !== 0 && status !== 3)
			throw new Error(`DNS failed for ${name} (${String(status)})`);
		let answers = (Array.isArray(list) ? list : [])
			.filter(isAnswer)
			.filter((a) => a.type === 1 && IPV4.test(a.data));
		if (status === 3 || !answers.length)
			throw Object.assign(new Error(`${name} has no IPv4 address`), {
				code: "ENOTFOUND",
			});
		let ttl = Math.min(MAX_TTL, ...answers.map((a) => a.TTL));
		let addresses = answers.map((a) => a.data);
		cache.set(name, { until: Date.now() + ttl * 1000, addresses });
		return addresses;
	};

	let open = (to: Target, ev: NetConnectionEvents): NetConnection => {
		let writer: WritableStreamDefaultWriter<Uint8Array> | undefined;
		let stream: wisp.Client.Stream | undefined;
		let early: Uint8Array[] = [];
		let buffered = 0;
		let paused = false;
		let wake: (() => void) | undefined;
		let done = false;
		let connected = false;

		let finish = (err: Error | null) => {
			if (done) return;
			done = true;
			ev.onClose(err);
		};

		let send = (w: WritableStreamDefaultWriter<Uint8Array>, data: Uint8Array) =>
			w.write(data).then(
				() => {
					buffered -= data.length;
					if (buffered === 0 && !done) ev.onDrain();
				},
				(err: unknown) => {
					stream?.close();
					finish(error(err));
				},
			);

		void (async () => {
			try {
				let c = await client();
				if (done) return;
				stream = c.tcp(to.host, to.port);
				writer = stream.writable.getWriter();
				for (let d of early.splice(0)) void send(writer, d);
				await stream.opened;
				if (done) return stream.close();
				connected = true;
				observe({ type: "connect", ...to, state: "allowed" });
				ev.onConnect();
				let reader = stream.readable.getReader();
				for (let r = await reader.read(); !r.done; r = await reader.read()) {
					while (paused && !done)
						await new Promise<void>((w) => void (wake = w));
					if (done) return void reader.cancel();
					observe({ type: "bytes", ...to, bytes: r.value.length });
					ev.onData(r.value);
				}
				if (done) return;
				ev.onEnd();
				finish(null);
			} catch (err) {
				if (!connected) observe({ type: "connect", ...to, state: "failed" });
				finish(error(err));
			}
		})();

		return {
			write(data) {
				if (done) return;
				let copy = data.slice();
				buffered += copy.length;
				observe({ type: "bytes", ...to, bytes: copy.length });
				if (writer) void send(writer, copy);
				else early.push(copy);
			},
			// Wisp has no half-close: the stream stays open for the reply.
			end() {},
			destroy() {
				done = true;
				wake?.();
				stream?.close();
			},
			pause() {
				paused = true;
			},
			resume() {
				paused = false;
				let w = wake;
				wake = undefined;
				w?.();
			},
			get buffered() {
				return buffered;
			},
		};
	};

	return {
		async lookup(name) {
			if (!allow()) {
				observe({ type: "lookup", name, state: "blocked" });
				throw blocked();
			}
			try {
				var addresses = await resolve(name);
			} catch (err) {
				observe({ type: "lookup", name, state: "failed" });
				throw err;
			}
			observe({ type: "lookup", name, state: "allowed" });
			for (let a of addresses) names.set(a, name);
			return addresses;
		},

		connect(addr, ev) {
			let to: Target = { ...addr, name: names.get(addr.host) };
			if (allow()) return open(to, ev);
			observe({ type: "connect", ...to, state: "blocked" });
			queueMicrotask(() => ev.onClose(blocked()));
			return {
				write() {},
				end() {},
				destroy() {},
				pause() {},
				resume() {},
				buffered: 0,
			};
		},

		close() {
			let c = current;
			current = undefined;
			void c?.then(
				(x) => x.close(),
				() => {},
			);
		},
	};
}
