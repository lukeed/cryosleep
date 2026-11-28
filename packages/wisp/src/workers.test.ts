import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { join } from "node:path";

import { convertV4MiniflareOptions, Miniflare } from "miniflare";

import * as echo from "./fixtures/echo";
import * as wisp from "./index";
import { Reason } from "./packet";

import type { Echo } from "./fixtures/echo";

setDefaultTimeout(60_000);

let tcp: Echo;
let mf: Miniflare;
let url = "";

beforeAll(async () => {
	tcp = await echo.tcp();
	let built = await Bun.build({
		entrypoints: [join(import.meta.dir, "fixtures/worker.ts")],
		target: "browser",
		format: "esm",
		external: ["cloudflare:sockets"],
	});
	if (!built.success)
		throw new AggregateError(built.logs, "Worker build failed");
	mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: await built.outputs[0]!.text(),
			compatibilityDate: "2026-11-20",
		}),
	);
	url = `${String(await mf.ready).replace(/^http/, "ws")}?port=${tcp.port}`;
});

afterAll(async () => {
	tcp.close();
	await mf?.dispose();
});

describe("workers", () => {
	test("serves Wisp from a Worker over cloudflare:sockets", async () => {
		let c = await wisp.connect(url);
		expect(c.version).toBe(2);
		expect(c.motd).toBe("from workers");
		expect(c.features).toEqual({ udp: false, confirm: true });
		let s = c.tcp("127.0.0.1", tcp.port);
		await s.opened;
		let data = new TextEncoder().encode("y".repeat(300_000));
		let back = echo.read(s.readable, data.length);
		await s.writable.getWriter().write(data);
		expect(await back).toEqual(data);
		s.close();
		expect(await c.tcp("127.0.0.1", tcp.port + 1).closed).toBe(Reason.Blocked);
		await expect(c.udp("127.0.0.1", 53).closed).resolves.toBe(Reason.Invalid);
		c.close();
	});

	test("answers plain requests with 426", async () => {
		let res = await mf.dispatchFetch(url.replace(/^ws/, "http"));
		expect(res.status).toBe(426);
	});
});
