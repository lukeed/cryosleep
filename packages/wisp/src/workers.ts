import { connect } from "cloudflare:sockets";

import * as server from "./server";
import { Reason } from "./packet";

import type { Dialer } from "./server";

export type Options = server.Options<Request>;

/**
 * Workers connect over TCP with `cloudflare:sockets`. They cannot reach private
 * networks, and they have no UDP.
 */
const dialer: Dialer = {
	async tcp(target, { signal }) {
		let socket = connect({
			hostname: target.host.replace(/^\[|\]$/g, ""),
			port: target.port,
		});
		let stop = () => void socket.close();
		signal.addEventListener("abort", stop, { once: true });
		try {
			await socket.opened;
		} catch (err) {
			throw Object.assign(new Error(String(err)), {
				reason: signal.aborted ? Reason.Timeout : Reason.Unreachable,
			});
		} finally {
			signal.removeEventListener("abort", stop);
		}
		return {
			readable: socket.readable,
			writable: socket.writable,
			close: () => void socket.close(),
		};
	},
};

/**
 * Answers a WebSocket upgrade with a Wisp session, in a Worker or a Durable
 * Object. Other requests get 426.
 *
 * @example
 * 	export default { fetch: (req) => workers.handle(req, { motd: "hi" }) };
 */
export function handle(request: Request, options: Options = {}): Response {
	if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
		return new Response("Expected a WebSocket upgrade", { status: 426 });
	let first = request.headers
		.get("sec-websocket-protocol")
		?.split(",")[0]
		?.trim();
	let pair = new WebSocketPair();
	let [client, ws] = [pair[0], pair[1]];
	ws.accept();
	ws.binaryType = "arraybuffer";
	let session = server.create(dialer, options).accept(
		{
			send: (data) => ws.send(data),
			close: (code, reason) => ws.close(code, reason),
		},
		{ v2: !!first, request },
	);
	ws.addEventListener("message", (e: MessageEvent) => {
		if (!(e.data instanceof ArrayBuffer)) return session.close();
		session.receive(new Uint8Array(e.data));
	});
	ws.addEventListener("close", () => session.close());
	ws.addEventListener("error", () => session.close());
	let init = {
		status: 101,
		webSocket: client,
		headers: first ? { "sec-websocket-protocol": first } : undefined,
	};
	return new Response(null, init);
}
