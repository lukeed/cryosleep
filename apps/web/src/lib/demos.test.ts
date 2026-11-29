import { describe, expect, test } from "bun:test";

import meta from "unkernel/package.json" with { type: "json" };

import { DEMOS, find, PAGES } from "./demos";

describe("demos", () => {
	test("were frozen on the pinned unkernel, so they still thaw (run `bun run demos` after a pin change)", () => {
		for (let [name, d] of Object.entries(DEMOS))
			expect({ name, unkernel: d.unkernel }).toEqual({
				name,
				unkernel: meta.version,
			});
	});

	test("each has a page, and only real names resolve", () => {
		expect(Object.keys(PAGES).sort()).toEqual(Object.keys(DEMOS).sort());
		expect(find("/d/pod")?.heading).toBe("A machine frozen mid-command");
		expect(find("/d/nope")).toBeUndefined();
		expect(find("/d/pod/x")).toBeUndefined();
	});
});
