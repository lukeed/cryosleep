import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";

import * as bun from "./bun";
import * as echo from "./fixtures/echo";
import * as wisp from "./index";
import { Reason } from "./packet";

import type { Server } from "bun";
import type { Echo } from "./fixtures/echo";

setDefaultTimeout(30_000);

let tcp: Echo;
let udp: Echo;
let servers: Server<bun.Data>[] = [];

beforeAll(async () => {
	tcp = await echo.tcp();
	udp = await echo.udp();
});

afterAll(() => {
	tcp.close();
	udp.close();
	for (let s of servers) void s.stop(true);
});

function serve(options: bun.Options = {}): string {
	let w = bun.create(options);
	let server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: (req, srv) =>
			w.upgrade(req, srv)
				? undefined
				: new Response("not wisp", { status: 400 }),
		websocket: w.websocket,
	});
	servers.push(server);
	return `ws://127.0.0.1:${server.port}/`;
}

function bytes(size: number): Uint8Array {
	let out = new Uint8Array(size);
	for (let i = 0; i < size; i++) out[i] = (i * 31 + 7) & 0xff;
	return out;
}

async function roundtrip(c: wisp.Client, size: number): Promise<void> {
	let s = c.tcp("127.0.0.1", tcp.port);
	await s.opened;
	let data = bytes(size);
	let writer = s.writable.getWriter();
	let back = echo.read(s.readable, size);
	await writer.write(data);
	expect(await back).toEqual(data);
	s.close();
	expect(await s.closed).toBe(Reason.Voluntary);
}

describe("bun", () => {
	test("speaks v2: features, motd, and a TCP stream paced by a small buffer", async () => {
		let c = await wisp.connect(
			serve({ local: true, motd: "be nice", buffer: 4 }),
		);
		expect(c.version).toBe(2);
		expect(c.motd).toBe("be nice");
		expect(c.features).toEqual({ udp: true, confirm: true });
		await roundtrip(c, 3 * 1024 * 1024 + 17);
		c.close();
		await c.closed;
	});

	test("falls back to v1 for a client that asks for no subprotocol", async () => {
		let seen: boolean[] = [];
		let c = await wisp.connect(
			serve({
				local: true,
				allow: (_t, meta) => (seen.push(meta.user === undefined), true),
			}),
			{ version: 1 },
		);
		expect(c.version).toBe(1);
		expect(c.features).toEqual({ udp: false, confirm: false });
		await roundtrip(c, 100_000);
		expect(seen).toEqual([true]);
		c.close();
	});

	test("carries UDP datagrams", async () => {
		let c = await wisp.connect(serve({ local: true }));
		let d = c.udp("127.0.0.1", udp.port);
		let reader = d.readable.getReader();
		d.send(new TextEncoder().encode("ping"));
		let got = await reader.read();
		expect(new TextDecoder().decode(got.value)).toBe("echo:ping");
		d.close();
		c.close();
	});

	test("refuses local destinations unless allowed, and reports refused ports", async () => {
		let c = await wisp.connect(serve());
		let blocked = c.tcp("127.0.0.1", tcp.port);
		expect(await blocked.closed).toBe(Reason.Blocked);
		await expect(blocked.opened).rejects.toThrow(wisp.WispError);
		let byName = c.tcp("localhost", tcp.port);
		expect(await byName.closed).toBe(Reason.Blocked);
		c.close();

		let open = await wisp.connect(serve({ local: true }));
		let free = await echo.tcp();
		free.close();
		await Bun.sleep(50);
		expect(await open.tcp("127.0.0.1", free.port).closed).toBe(Reason.Refused);
		open.close();
	});

	test("lets the allow hook pick a reason", async () => {
		let c = await wisp.connect(
			serve({
				local: true,
				allow: (t) => (t.port === tcp.port ? Reason.Throttled : true),
			}),
		);
		expect(await c.tcp("127.0.0.1", tcp.port).closed).toBe(Reason.Throttled);
		c.close();
	});

	test("authenticates with a password, and refuses clients without one", async () => {
		let users: (string | undefined)[] = [];
		let url = serve({
			local: true,
			auth: {
				password: (user, pass) => user === "ripley" && pass === "nostromo",
			},
			allow: (_t, meta) => (users.push(meta.user), true),
		});
		let error = (p: Promise<unknown>) =>
			p.then(
				() => undefined,
				(e: unknown) => e,
			);
		let none = await error(wisp.connect(url));
		expect(none).toBeInstanceOf(wisp.WispError);
		expect(none).toMatchObject({ reason: Reason.AuthRequired });
		expect(
			await error(
				wisp.connect(url, { auth: { user: "ripley", password: "wrong" } }),
			),
		).toMatchObject({
			reason: Reason.BadPassword,
		});
		expect(await error(wisp.connect(url, { version: 1 }))).toMatchObject({
			reason: Reason.AuthRequired,
		});

		let c = await wisp.connect(url, {
			auth: { user: "ripley", password: "nostromo" },
		});
		expect(c.user).toBe("ripley");
		await roundtrip(c, 10);
		expect(users).toEqual(["ripley"]);
		c.close();
	});

	test("authenticates with an Ed25519 key", async () => {
		let key = await crypto.subtle.generateKey("Ed25519", true, [
			"sign",
			"verify",
		]);
		let other = await crypto.subtle.generateKey("Ed25519", true, [
			"sign",
			"verify",
		]);
		let hash = new Uint8Array(
			await crypto.subtle.digest(
				"SHA-256",
				await crypto.subtle.exportKey("raw", key.publicKey),
			),
		);
		let url = serve({
			local: true,
			auth: {
				key: (user, h) =>
					user === "ash" && h.every((b, i) => b === hash[i])
						? key.publicKey
						: undefined,
			},
		});
		let c = await wisp.connect(url, { auth: { user: "ash", key } });
		expect(c.user).toBe("ash");
		await roundtrip(c, 10);
		c.close();
		await expect(
			wisp.connect(url, { auth: { user: "ash", key: other } }),
		).rejects.toMatchObject({
			reason: Reason.BadSignature,
		});
	});

	test("closes a stream when the meter says so", async () => {
		let total = 0;
		let c = await wisp.connect(
			serve({ local: true, meter: (n) => (total += n) < 1000 }),
		);
		let s = c.tcp("127.0.0.1", tcp.port);
		void s.readable.pipeTo(new WritableStream()).catch(() => {});
		await s.writable.getWriter().write(bytes(5000));
		expect(await s.closed).toBe(Reason.Throttled);
		c.close();
	});

	test("ends every stream when the connection drops", async () => {
		let c = await wisp.connect(serve({ local: true }));
		let s = c.tcp("127.0.0.1", tcp.port);
		await s.opened;
		for (let srv of servers) void srv.stop(true);
		servers = [];
		expect(await s.closed).toBe(Reason.Network);
		await c.closed;
	});
});
