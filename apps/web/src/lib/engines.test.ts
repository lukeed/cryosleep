import { describe, expect, test } from "bun:test";

import pkg from "../../package.json" with { type: "json" };
import { CURRENT, engine, KEPT } from "./engines";

describe("engines", () => {
	test("keep a build for every unkernel alias in package.json, and nothing else", () => {
		let aliases = Object.keys(pkg.dependencies)
			.map((name) => /^unkernel-(.+)$/.exec(name)?.[1])
			.filter((v) => v !== undefined)
			.sort();
		expect(KEPT.map((e) => e.version).sort()).toEqual(aliases);
		for (let e of KEPT) {
			expect(e.distros).toBe(`/distros/${e.version}`);
			expect(e.version).not.toBe(CURRENT.version);
		}
	});

	test("find a build by the version a pod records", () => {
		expect(engine(CURRENT.version)).toBe(CURRENT);
		expect(engine("0.0.1-gone")).toBeUndefined();
	});
});
