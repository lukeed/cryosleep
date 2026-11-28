import { describe, expect, test } from "bun:test";

import * as packet from "./packet";
import { Kind, Reason, Type } from "./packet";

import type { Packet } from "./packet";

describe("packet", () => {
	test("round-trips every packet type", () => {
		let all: Packet[] = [
			{
				kind: Kind.Connect,
				stream: 7,
				type: Type.Tcp,
				port: 443,
				host: "example.com",
			},
			{
				kind: Kind.Connect,
				stream: 0xffff_ffff,
				type: Type.Udp,
				port: 53,
				host: "ünïcode.test",
			},
			{ kind: Kind.Data, stream: 7, data: Uint8Array.of(1, 2, 3) },
			{ kind: Kind.Continue, stream: 0, buffer: 128 },
			{ kind: Kind.Close, stream: 7, reason: Reason.Refused },
			{
				kind: Kind.Info,
				stream: 0,
				major: 2,
				minor: 0,
				extensions: [
					{ id: 1, data: new Uint8Array(0) },
					{ id: 4, data: new TextEncoder().encode("hello") },
				],
			},
		];
		for (let p of all) expect(packet.decode(packet.encode(p))).toEqual(p);
	});

	test("lays bytes out little-endian, as the spec does", () => {
		let bytes = packet.encode({
			kind: Kind.Connect,
			stream: 0x01020304,
			type: Type.Tcp,
			port: 0x0050,
			host: "a",
		});
		expect([...bytes]).toEqual([
			0x01, 0x04, 0x03, 0x02, 0x01, 0x01, 0x50, 0x00, 0x61,
		]);
	});

	test("rejects malformed packets", () => {
		let bad = [
			[],
			[0x02, 0, 0, 0],
			[0x09, 0, 0, 0, 0],
			[0x03, 1, 0, 0, 0, 1, 2],
			[0x04, 1, 0, 0, 0],
			[0x01, 1, 0, 0, 0, 0x03, 80, 0, 0x61],
			[0x01, 1, 0, 0, 0, 0x01, 80, 0],
			[0x01, 1, 0, 0, 0, 0x01, 80, 0, 0xff],
			[0x05, 0, 0, 0, 0, 2],
			[0x05, 0, 0, 0, 0, 2, 0, 1, 9, 0, 0, 0, 1],
		];
		for (let b of bad)
			expect(packet.decode(Uint8Array.from(b))).toBeUndefined();
	});
});
