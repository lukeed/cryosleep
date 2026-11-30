import * as dial from "./dial";
import * as server from "./server";

import type { IncomingMessage } from "node:http";
import type { Session } from "./server";

export type Options = server.Options<IncomingMessage> & {
	/**
	 * How to open sockets. @default `node:net` and `node:dgram`, refusing local
	 * addresses unless `local`
	 */
	dialer?: server.Dialer;
};

/** The parts of a `ws` WebSocket the server uses. */
export type WebSocketLike = {
	protocol: string;
	bufferedAmount: number;
	send(data: Uint8Array): void;
	close(code?: number, reason?: string): void;
	on(
		event: "message",
		listener: (data: unknown, binary: boolean) => void,
	): unknown;
	on(event: "close", listener: () => void): unknown;
};

export type Wisp = {
	/** Runs a session over a WebSocket that `ws` accepted for `request`. */
	accept(ws: WebSocketLike, request: IncomingMessage): Session;
};

const HIGH_WATER = 1 << 20;
const POLL = 10;

function bytes(data: unknown): Uint8Array | undefined {
	if (data instanceof Uint8Array) return data;
	if (data instanceof ArrayBuffer) return new Uint8Array(data);
	if (!Array.isArray(data) || !data.every((d) => d instanceof Uint8Array))
		return;
	let out = new Uint8Array(data.reduce((n, d) => n + d.length, 0));
	let at = 0;
	for (let d of data) {
		out.set(d, at);
		at += d.length;
	}
	return out;
}

/**
 * Picks the WebSocket subprotocol for `ws`'s `handleProtocols` option: the
 * first one offered, which marks a Wisp v2 client.
 *
 * @example
 * 	new WebSocketServer({ noServer: true, handleProtocols: node.protocol });
 */
export function protocol(offered: Set<string>): string | false {
	for (let p of offered) return p;
	return false;
}

/**
 * A Wisp server for Node with the `ws` package. Pass `protocol` as
 * `handleProtocols`, so v2 clients get their subprotocol.
 *
 * @example
 * 	let wisp = node.create();
 * 	let wss = new WebSocketServer({ server, handleProtocols: node.protocol });
 * 	wss.on("connection", (ws, req) => wisp.accept(ws, req));
 */
export function create(options: Options = {}): Wisp {
	let wisp = server.create(options.dialer ?? dial.dialer, options);
	return {
		accept(ws, request) {
			let session = wisp.accept(
				{
					send: (data) => ws.send(data),
					close: (code, reason) => ws.close(code, reason),
					ready() {
						if (ws.bufferedAmount <= HIGH_WATER) return;
						return (async () => {
							while (ws.bufferedAmount > HIGH_WATER)
								await new Promise((r) => setTimeout(r, POLL));
						})();
					},
				},
				{ v2: ws.protocol !== "", request },
			);
			ws.on("message", (data, binary) => {
				let b = binary ? bytes(data) : undefined;
				if (!b) return session.close();
				session.receive(b);
			});
			ws.on("close", () => session.close());
			return session;
		},
	};
}
