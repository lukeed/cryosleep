import * as dgram from "node:dgram";
import { lookup } from "node:dns/promises";
import * as net from "node:net";

import * as address from "./address";
import { Reason } from "./packet";

import type { Conn, Datagrams, Dialer, Target } from "./server";

/**
 * The first address of `host` that may be reached: public ones only, unless
 * `local`.
 */
async function resolve(
	host: string,
	local: boolean,
): Promise<{ address: string; family: 4 | 6 }> {
	let name = host.replace(/^\[|\]$/g, "");
	let found = net.isIP(name)
		? [{ address: name, family: net.isIP(name) }]
		: await lookup(name, { all: true, verbatim: true });
	let ok = found.find((a) => local || address.isPublic(a.address) === true);
	if (!ok)
		throw Object.assign(new Error(`${host} is not a public address`), {
			reason: Reason.Blocked,
		});
	return { address: ok.address, family: ok.family === 6 ? 6 : 4 };
}

function aborted(): Error {
	return Object.assign(new Error("The connection timed out"), {
		reason: Reason.Timeout,
	});
}

/**
 * Opens TCP and UDP sockets with `node:net` and `node:dgram`, in Node and Bun.
 * Names resolve first, and the dialer refuses loopback, private and link-local
 * results unless `local` is set, so DNS cannot point a client at the server's
 * own network.
 *
 * @example
 * 	let server = wisp.create(dial.dialer, options);
 */
export const dialer: Dialer = {
	async tcp(target: Target, { local, signal }): Promise<Conn> {
		let to = await resolve(target.host, local);
		let socket = net.connect({
			host: to.address,
			port: target.port,
			family: to.family,
		});
		let { promise, resolve: ready, reject } = Promise.withResolvers<void>();
		let stop = () => {
			socket.destroy();
			reject(aborted());
		};
		signal.addEventListener("abort", stop, { once: true });
		socket.once("connect", () => ready());
		socket.once("error", (err) => reject(err));
		try {
			await promise;
		} finally {
			signal.removeEventListener("abort", stop);
		}
		let readable = new ReadableStream<Uint8Array>(
			{
				start(c) {
					socket.on("data", (chunk: Buffer) => {
						c.enqueue(
							new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength),
						);
						if ((c.desiredSize ?? 0) <= 0) socket.pause();
					});
					socket.once("end", () => {
						try {
							c.close();
						} catch {}
					});
					socket.once("error", (err) => c.error(err));
				},
				pull: () => void socket.resume(),
				cancel: () => void socket.destroy(),
			},
			{ highWaterMark: 16 },
		);
		let writable = new WritableStream<Uint8Array>({
			write: (chunk) =>
				new Promise<void>((done, fail) =>
					socket.write(chunk, (err) => (err ? fail(err) : done())),
				),
			close: () => void socket.end(),
			abort: () => void socket.destroy(),
		});
		return { readable, writable, close: () => void socket.destroy() };
	},

	async udp(target: Target, { local, signal }): Promise<Datagrams> {
		let to = await resolve(target.host, local);
		let socket = dgram.createSocket(to.family === 6 ? "udp6" : "udp4");
		let { promise, resolve: ready, reject } = Promise.withResolvers<void>();
		let stop = () => reject(aborted());
		signal.addEventListener("abort", stop, { once: true });
		socket.once("error", (err) => reject(err));
		socket.connect(target.port, to.address, () => ready());
		try {
			await promise;
		} catch (err) {
			socket.close();
			throw err;
		} finally {
			signal.removeEventListener("abort", stop);
		}
		let open = true;
		let readable = new ReadableStream<Uint8Array>({
			start(c) {
				socket.on("message", (msg: Buffer) =>
					c.enqueue(new Uint8Array(msg.buffer, msg.byteOffset, msg.byteLength)),
				);
				socket.once("close", () => {
					try {
						c.close();
					} catch {}
				});
			},
			cancel: () => close(),
		});
		let close = () => {
			if (!open) return;
			open = false;
			socket.close();
		};
		return {
			readable,
			send: (data) => void (open && socket.send(data)),
			close,
		};
	},
};
