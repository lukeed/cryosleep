import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";

import { createKernel, wispBackend } from "unkernel";

import * as bun from "./bun";
import * as dial from "./dial";

setDefaultTimeout(60_000);

let stop: (() => void)[] = [];

afterAll(() => {
	for (let s of stop) s();
});

describe("unkernel", () => {
	test("a guest reaches the web through unkernel's own Wisp v1 client", async () => {
		let site = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: () => new Response("hello from the host"),
		});
		let w = bun.create({
			local: true,
			dialer: {
				tcp: (t, o) =>
					dial.dialer.tcp(
						{ ...t, host: t.host === "host.test" ? "127.0.0.1" : t.host },
						o,
					),
			},
		});
		let server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: (req, srv) =>
				w.upgrade(req, srv) ? undefined : new Response("no", { status: 400 }),
			websocket: w.websocket,
		});
		let vm = await createKernel({
			memoryMiB: 256,
			net: wispBackend(`ws://127.0.0.1:${server.port}/`),
		});
		stop.push(
			() => vm.stop(),
			() => void site.stop(true),
			() => void server.stop(true),
		);
		let r = await vm.exec("wget", ["-qO-", `http://host.test:${site.port}/`]);
		expect(r.stdout).toBe("hello from the host");
	});
});
