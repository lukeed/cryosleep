import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";

import * as limits from "./limits";
import { worker } from "./testing";

import type { Worker } from "./testing";

setDefaultTimeout(60_000);

let w: Worker;

beforeAll(async () => {
	w = await worker(() => undefined);
});

afterAll(() => w.dispose());

async function usage(key: string): Promise<unknown> {
	return w.db
		.prepare("SELECT count, bytes FROM usage WHERE key = ?1")
		.bind(key)
		.first();
}

describe("quotas", () => {
	test("charge every quota together, or none when one is full", async () => {
		let wide = { key: "wide", count: 100, bytes: 1000 };
		let narrow = { key: "narrow", count: 1, bytes: 1000 };
		expect(await limits.take(w.db, [wide, narrow], 10)).toBeUndefined();
		expect(await usage("wide")).toEqual({ count: 1, bytes: 10 });
		expect(await usage("narrow")).toEqual({ count: 1, bytes: 10 });

		expect(await limits.take(w.db, [wide, narrow], 10)).toBe("narrow");
		expect(await usage("wide")).toEqual({ count: 1, bytes: 10 });
		expect(await usage("narrow")).toEqual({ count: 1, bytes: 10 });

		expect(await limits.take(w.db, [{ ...wide, bytes: 5 }], 10)).toBe("wide");
		expect(await usage("wide")).toEqual({ count: 1, bytes: 10 });
	});
});
