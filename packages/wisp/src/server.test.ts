import { describe, expect, test } from "bun:test";

import * as packet from "./packet";
import { Kind, Reason, Type } from "./packet";
import * as server from "./server";

import type { Packet } from "./packet";

const BUFFER = 4;

/** A v1 session whose TCP target takes each write only when the test says. */
function session() {
	let sent: Packet[] = [];
	let pending: (() => void)[] = [];
	let conn: server.Conn = {
		readable: new ReadableStream(),
		writable: new WritableStream({
			write: () => new Promise<void>((r) => pending.push(r)),
		}),
		close() {},
	};
	let s = server
		.create({ tcp: async () => conn }, { buffer: BUFFER, local: true })
		.accept(
			{ send: (d) => void sent.push(packet.decode(d)!), close() {} },
			{ v2: false, request: undefined },
		);
	let tick = () => new Promise((r) => setTimeout(r, 0));
	let receive = async (p: Packet) => {
		s.receive(packet.encode(p));
		await tick();
	};
	let data = (n: number) =>
		Array.from({ length: n }, () =>
			receive({ kind: Kind.Data, stream: 1, data: new Uint8Array([1]) }),
		).reduce((a, b) => a.then(() => b), Promise.resolve());
	let write = async (n: number) => {
		for (let i = 0; i < n; i++) {
			while (!pending.length) await tick();
			pending.shift()!();
			await tick();
		}
	};
	let closed = () =>
		sent.find((p) => p.kind === Kind.Close && p.stream === 1) as
			Packet.Close | undefined;
	let credit = () =>
		(
			sent.findLast((p) => p.kind === Kind.Continue && p.stream === 1) as
				Packet.Continue | undefined
		)?.buffer;
	let open = () =>
		receive({
			kind: Kind.Connect,
			stream: 1,
			type: Type.Tcp,
			port: 7,
			host: "127.0.0.1",
		});
	return { open, data, write, closed, credit };
}

describe("server", () => {
	test("keeps a stream whose client sent its last grant while a CONTINUE was on the way", async () => {
		let s = session();
		await s.open();
		await s.data(BUFFER);
		await s.write(2);
		expect(s.credit()).toBe(2);
		await s.write(2);
		expect(s.credit()).toBe(BUFFER);
		await s.data(2 + BUFFER);
		expect(s.closed()).toBeUndefined();
	});

	test("closes a stream whose client sends past any grant", async () => {
		let s = session();
		await s.open();
		await s.data(3 * BUFFER);
		expect(s.closed()?.reason).toBe(Reason.Throttled);
	});
});
