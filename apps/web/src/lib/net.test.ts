import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import * as nodeNet from "node:net";

import * as bun from "@cryosleep/wisp/bun";

import * as net from "./net";

import type { Server } from "bun";
import type { NetConnectionEvents } from "unkernel";

setDefaultTimeout(30_000);

let echo: nodeNet.Server;
let bye: nodeNet.Server;
let server: Server<bun.Data>;
let url = "";

function port(s: nodeNet.Server): number {
	let at = s.address();
	if (!at || typeof at === "string") throw new Error("no port");
	return at.port;
}

beforeAll(async () => {
	echo = nodeNet.createServer((s) => s.pipe(s));
	bye = nodeNet.createServer((s) => s.end("bye"));
	await new Promise<void>((r) => echo.listen(0, "127.0.0.1", r));
	await new Promise<void>((r) => bye.listen(0, "127.0.0.1", r));
	let w = bun.create({
		local: true,
		auth: { password: (_u, p) => p === "token-1" },
	});
	server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: (req, srv) =>
			w.upgrade(req, srv) ? undefined : new Response("no", { status: 400 }),
		websocket: w.websocket,
	});
	url = `ws://127.0.0.1:${server.port}/`;
});

afterAll(() => {
	echo.close();
	bye.close();
	void server.stop(true);
});

function events() {
	let log: string[] = [];
	let data = "";
	let { promise: closed, resolve } = Promise.withResolvers<Error | null>();
	let ev: NetConnectionEvents = {
		onConnect: () => log.push("connect"),
		onData: (d) => void (data += new TextDecoder().decode(d)),
		onEnd: () => log.push("end"),
		onDrain: () => log.push("drain"),
		onClose: (err) => (log.push("close"), resolve(err)),
	};
	return { ev, log, closed, text: () => data };
}

async function until(check: () => boolean): Promise<void> {
	for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(10);
	expect(check()).toBe(true);
}

let doh = "https://doh.test/dns-query";

describe("net", () => {
	test("carries a guest's TCP connection through Wisp, with writes before it opens", async () => {
		let b = net.backend({ url, doh, token: async () => "token-1" });
		let e = events();
		let conn = b.connect({ host: "127.0.0.1", port: port(echo) }, e.ev);
		conn.write(new TextEncoder().encode("early "));
		await until(() => e.log.includes("connect"));
		conn.write(new TextEncoder().encode("late"));
		await until(() => e.text() === "early late");
		expect(conn.buffered).toBe(0);
		expect(e.log).toContain("drain");
		conn.destroy();
		b.close?.();
	});

	test("reports the remote end, then a clean close", async () => {
		let b = net.backend({ url, doh, token: async () => "token-1" });
		let e = events();
		b.connect({ host: "127.0.0.1", port: port(bye) }, e.ev);
		expect(await e.closed).toBeNull();
		expect(e.text()).toBe("bye");
		expect(e.log).toEqual(["connect", "end", "close"]);
		b.close?.();
	});

	test("waits while paused", async () => {
		let b = net.backend({ url, doh, token: async () => "token-1" });
		let e = events();
		let conn = b.connect({ host: "127.0.0.1", port: port(echo) }, e.ev);
		await until(() => e.log.includes("connect"));
		conn.pause();
		conn.write(new TextEncoder().encode("held"));
		await Bun.sleep(100);
		expect(e.text()).toBe("");
		conn.resume();
		await until(() => e.text() === "held");
		conn.destroy();
		b.close?.();
	});

	test("closes with an error when signed out or refused", async () => {
		let out = events();
		net
			.backend({ url, doh, token: async () => undefined })
			.connect({ host: "127.0.0.1", port: 1 }, out.ev);
		expect((await out.closed)?.message).toBe("Sign in to use the network");
		let bad = events();
		net
			.backend({ url, doh, token: async () => "wrong" })
			.connect({ host: "127.0.0.1", port: 1 }, bad.ev);
		expect(await bad.closed).toBeInstanceOf(Error);
	});

	test("looks names up over HTTPS, caches them, and reports names that do not exist", async () => {
		let asked: string[] = [];
		let fake: typeof fetch = Object.assign(
			async (input: RequestInfo | URL) => {
				let name = new URL(String(input)).searchParams.get("name") ?? "";
				asked.push(name);
				if (name === "nowhere.test") return Response.json({ Status: 3 });
				return Response.json({
					Status: 0,
					Answer: [
						{ type: 5, data: "alias.test.", TTL: 60 },
						{ type: 1, data: "93.184.215.14", TTL: 60 },
						{ type: 1, data: "93.184.215.15", TTL: 30 },
					],
				});
			},
			{ preconnect: fetch.preconnect },
		);
		let b = net.backend({
			url,
			doh,
			token: async () => "token-1",
			fetch: fake,
		});
		expect(await b.lookup("example.test")).toEqual([
			"93.184.215.14",
			"93.184.215.15",
		]);
		expect(await b.lookup("example.test")).toEqual([
			"93.184.215.14",
			"93.184.215.15",
		]);
		expect(asked).toEqual(["example.test"]);
		await expect(b.lookup("nowhere.test")).rejects.toMatchObject({
			code: "ENOTFOUND",
		});
	});
});
