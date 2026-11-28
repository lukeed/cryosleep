import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { createServer } from "node:http";

import { WebSocketServer } from "ws";

import * as echo from "./fixtures/echo";
import * as wisp from "./index";
import * as node from "./node";
import { Reason } from "./packet";

import type { Server } from "node:http";
import type { Echo } from "./fixtures/echo";

setDefaultTimeout(30_000);

let tcp: Echo;
let http: Server;
let url = "";

beforeAll(async () => {
	tcp = await echo.tcp();
	let w = node.create({ local: true, motd: "from node" });
	http = createServer((_req, res) => res.end("not wisp"));
	let wss = new WebSocketServer({
		server: http,
		handleProtocols: node.protocol,
	});
	wss.on("connection", (ws, req) => w.accept(ws, req));
	await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
	let at = http.address();
	if (!at || typeof at === "string") throw new Error("no port");
	url = `ws://127.0.0.1:${at.port}/`;
});

afterAll(() => {
	tcp.close();
	http.closeAllConnections();
	http.close();
});

describe("node", () => {
	for (let version of [2, 1] as const)
		test(`echoes a TCP stream over ws, as v${version}`, async () => {
			let c = await wisp.connect(url, { version });
			expect(c.version).toBe(version);
			expect(c.motd).toBe(version === 2 ? "from node" : undefined);
			let s = c.tcp("127.0.0.1", tcp.port);
			let data = new TextEncoder().encode("x".repeat(200_000));
			let back = echo.read(s.readable, data.length);
			await s.writable.getWriter().write(data);
			expect(await back).toEqual(data);
			s.close();
			expect(await s.closed).toBe(Reason.Voluntary);
			c.close();
		});
});
