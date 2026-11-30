import * as dial from "./dial";
import * as server from "./server";

import type { Server as Bun, ServerWebSocket, WebSocketHandler } from "bun";
import type { Session } from "./server";

export type Options = server.Options<Request> & {
	/**
	 * How to open sockets. @default `node:net` and `node:dgram`, refusing local
	 * addresses unless `local`
	 */
	dialer?: server.Dialer;
};

/**
 * What each Bun WebSocket carries: the request, the version, and its session
 * once open.
 */
export type Data = {
	request: Request;
	v2: boolean;
	session: Session | undefined;
	drained: (() => void) | undefined;
};

export type Wisp = {
	/**
	 * Upgrades `request` to a Wisp WebSocket. Returns `false` when it is not a
	 * WebSocket request.
	 */
	upgrade(request: Request, bun: Bun<Data>): boolean;
	/** The `websocket` handlers for `Bun.serve`. */
	websocket: WebSocketHandler<Data>;
};

const HIGH_WATER = 1 << 20;

function socket(ws: ServerWebSocket<Data>): server.Socket {
	return {
		send: (data) => void ws.send(data),
		close: (code, reason) => ws.close(code, reason),
		ready() {
			if (ws.getBufferedAmount() < HIGH_WATER) return;
			return new Promise<void>((resolve) => void (ws.data.drained = resolve));
		},
	};
}

/**
 * A Wisp server for `Bun.serve`.
 *
 * @example
 * 	let wisp = bun.create({ motd: "hi" });
 * 	Bun.serve({ fetch: (req, srv) => (wisp.upgrade(req, srv) ? undefined : new Response("ok")), websocket: wisp.websocket });
 */
export function create(options: Options = {}): Wisp {
	let wisp = server.create(options.dialer ?? dial.dialer, options);
	return {
		upgrade(request, bun) {
			let offered = request.headers.get("sec-websocket-protocol");
			let first = offered?.split(",")[0]?.trim();
			return bun.upgrade(request, {
				data: { request, v2: !!first, session: undefined, drained: undefined },
				headers: first ? { "sec-websocket-protocol": first } : undefined,
			});
		},
		websocket: {
			open(ws) {
				ws.binaryType = "uint8array";
				ws.data.session = wisp.accept(socket(ws), {
					v2: ws.data.v2,
					request: ws.data.request,
				});
			},
			message(ws, message) {
				if (typeof message === "string") return ws.data.session?.close();
				ws.data.session?.receive(message);
			},
			drain(ws) {
				let done = ws.data.drained;
				ws.data.drained = undefined;
				done?.();
			},
			close(ws) {
				ws.data.session?.close();
				ws.data.drained?.();
			},
		},
	};
}
