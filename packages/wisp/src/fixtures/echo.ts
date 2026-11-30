import * as dgram from "node:dgram";
import * as net from "node:net";

export type Echo = { port: number; close(): void };

/** A TCP server on 127.0.0.1 that sends back what it gets. */
export async function tcp(): Promise<Echo> {
	let server = net.createServer((s) => s.pipe(s));
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	let at = server.address();
	if (!at || typeof at === "string")
		throw new Error("The echo server has no port");
	return { port: at.port, close: () => void server.close() };
}

/**
 * A UDP socket on 127.0.0.1 that answers each datagram with "echo:" and the
 * datagram.
 */
export async function udp(): Promise<Echo> {
	let socket = dgram.createSocket("udp4");
	socket.on("message", (msg, from) =>
		socket.send(
			Buffer.concat([Buffer.from("echo:"), msg]),
			from.port,
			from.address,
		),
	);
	await new Promise<void>((r) => socket.bind(0, "127.0.0.1", r));
	return { port: socket.address().port, close: () => socket.close() };
}

/** Reads `stream` until it has `size` bytes, or it ends. */
export async function read(
	stream: ReadableStream<Uint8Array>,
	size: number,
): Promise<Uint8Array> {
	let out = new Uint8Array(size);
	let at = 0;
	let reader = stream.getReader();
	while (at < size) {
		let r = await reader.read();
		if (r.done) break;
		out.set(r.value.subarray(0, size - at), at);
		at += r.value.length;
	}
	reader.releaseLock();
	return out.subarray(0, Math.min(at, size));
}
