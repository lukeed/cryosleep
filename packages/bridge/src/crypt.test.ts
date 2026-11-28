import { describe, expect, test } from "bun:test";

import * as crypt from "./crypt";

const SECRET =
	"AGE-SECRET-KEY-1QQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQ";

describe("relay frames", () => {
	test("round-trip only between the right peers, on the right lane, unaltered", async () => {
		let keys = await crypt.derive(SECRET);
		let data = new TextEncoder().encode("ls -la ~/.ssh\n");
		let wire = await crypt.seal(keys, "alice123", "bob45678", 0, data);
		expect(new TextDecoder().decode(wire)).not.toContain("ssh");
		expect(await crypt.open(keys, "alice123", "bob45678", 0, wire)).toEqual(
			data,
		);
		expect(
			await crypt.open(keys, "mallory1", "bob45678", 0, wire),
		).toBeUndefined();
		expect(
			await crypt.open(keys, "alice123", "bob45678", 1, wire),
		).toBeUndefined();
		let altered = wire.slice();
		altered[20]! ^= 1;
		expect(
			await crypt.open(keys, "alice123", "bob45678", 0, altered),
		).toBeUndefined();
		let server = await crypt.derive(
			"sha256-of-the-secret-is-all-the-server-knows",
		);
		expect(
			await crypt.open(server, "alice123", "bob45678", 0, wire),
		).toBeUndefined();
		expect(
			await crypt.open(
				keys,
				"alice123",
				"bob45678",
				0,
				await crypt.seal(server, "alice123", "bob45678", 0, data),
			),
		).toBeUndefined();
	});
});

describe("signals", () => {
	test("verify only for the sender and recipient they were signed for", async () => {
		let keys = await crypt.derive(SECRET);
		let payload = {
			description: { type: "offer", sdp: "v=0 fingerprint:sha-256 AA:BB" },
		};
		let mac = await crypt.sign(keys, "alice123", "bob45678", payload);
		expect(await crypt.check(keys, "alice123", "bob45678", payload, mac)).toBe(
			true,
		);
		expect(await crypt.check(keys, "alice123", "carol999", payload, mac)).toBe(
			false,
		);
		expect(
			await crypt.check(
				keys,
				"alice123",
				"bob45678",
				{ ...payload, extra: 1 },
				mac,
			),
		).toBe(false);
		expect(
			await crypt.check(keys, "alice123", "bob45678", payload, "not base64!"),
		).toBe(false);
		expect(
			await crypt.check(keys, "alice123", "bob45678", payload, undefined),
		).toBe(false);
	});
});

describe("queue", () => {
	test("keeps order per key even when earlier work is slower", async () => {
		let order = crypt.queue();
		let seen: number[] = [];
		let done = Promise.withResolvers<void>();
		order("a", async () => {
			await new Promise((r) => setTimeout(r, 30));
			seen.push(1);
		});
		order("a", async () => {
			seen.push(2);
			done.resolve();
		});
		await done.promise;
		expect(seen).toEqual([1, 2]);
	});
});
