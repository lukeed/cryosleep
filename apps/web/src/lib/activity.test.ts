import { describe, expect, test } from "bun:test";

import * as activity from "./activity";

describe("activity", () => {
	test("folds lookups into the connections they led to, newest first", async () => {
		let a = activity.create(true);
		a.record({ type: "lookup", name: "github.com", state: "allowed" });
		a.record({
			type: "connect",
			host: "140.82.112.4",
			name: "github.com",
			port: 443,
			state: "allowed",
		});
		a.record({
			type: "bytes",
			host: "140.82.112.4",
			name: "github.com",
			port: 443,
			bytes: 1200,
		});
		await Bun.sleep(2);
		a.record({ type: "lookup", name: "nowhere.test", state: "failed" });
		expect(a.entries().map((e) => [e.what, e.state, e.times, e.bytes])).toEqual(
			[
				["nowhere.test", "failed", 1, 0],
				["github.com:443", "allowed", 1, 1200],
			],
		);
	});

	test("counts blocked tries, and cuts connections when turned off", () => {
		let cut = 0;
		let seen = 0;
		let a = activity.create(true, () => cut++);
		a.watch(() => seen++);
		a.setAllowed(false);
		a.setAllowed(false);
		a.record({
			type: "lookup",
			name: "dl-cdn.alpinelinux.org",
			state: "blocked",
		});
		a.record({
			type: "lookup",
			name: "dl-cdn.alpinelinux.org",
			state: "blocked",
		});
		expect(cut).toBe(1);
		expect(seen).toBe(3);
		expect(a.allowed()).toBe(false);
		expect(a.entries()).toMatchObject([
			{ what: "dl-cdn.alpinelinux.org", state: "blocked", times: 2 },
		]);
	});
});
