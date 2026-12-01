import { describe, expect, setDefaultTimeout, test } from "bun:test";

import * as pod from "@cryosleep/pod";

import pkg from "../../package.json" with { type: "json" };
import { built, CURRENT, engine, KEPT } from "./engines";

import type { createKernel } from "unkernel";

setDefaultTimeout(60_000);

/** Each build's Node SDK, to boot its kernel outside the browser. */
const NODE: Record<
	string,
	() => Promise<{ createKernel: typeof createKernel }>
> = {
	[CURRENT.version]: () => import("unkernel"),
	"0.2.0-261127-3b71fa5": () =>
		import("unkernel-0.2.0-261127-3b71fa5") as unknown as Promise<{
			createKernel: typeof createKernel;
		}>,
};

describe("engines", () => {
	test("keep a build for every unkernel alias in package.json, and nothing else", () => {
		let aliases = Object.keys(pkg.dependencies)
			.map((name) => /^unkernel-(.+)$/.exec(name)?.[1])
			.filter((v) => v !== undefined)
			.sort();
		expect(KEPT.map((e) => e.version).sort()).toEqual(aliases);
		expect(Object.keys(NODE).sort()).toEqual(
			[CURRENT.version, ...aliases].sort(),
		);
		for (let e of KEPT) {
			expect(e.distros).toBe(`/distros/${e.version}`);
			expect(e.version).not.toBe(CURRENT.version);
		}
	});

	test("find a build by the version a pod records, or by its public kernel hash", () => {
		expect(engine(CURRENT.version)).toBe(CURRENT);
		expect(engine("0.0.1-gone")).toBeUndefined();
		for (let e of [CURRENT, ...KEPT]) expect(built(e.build)).toBe(e);
		expect(built("0000000000000000")).toBeUndefined();
	});

	test("name each build's kernel by the hash its pods publish", async () => {
		for (let e of [CURRENT, ...KEPT]) {
			let vm = await (await NODE[e.version]!()).createKernel({ memoryMiB: 64 });
			await vm.exec("true");
			let snapshot = await vm.snapshot({ stop: true });
			let made = pod.create(snapshot, { unkernel: e.version });
			expect({
				version: e.version,
				build: (await pod.describe(made.manifest)).kernel,
			}).toEqual({ version: e.version, build: e.build });
		}
	});
});
