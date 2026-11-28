import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { readFile } from "node:fs/promises";
import * as net from "node:net";
import { join } from "node:path";

import * as wisp from "@cryosleep/wisp";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";

import * as auth from "../../api/src/auth";
import * as limits from "../../api/src/limits";

setDefaultTimeout(60_000);

const KEYS = {
	TOKEN_SECRET: "test-token-secret-0123456789abcdef",
	API_ORIGIN: "https://api.cryosleep.dev",
};
const WEB = "https://cryosleep.dev";

let echo: net.Server;
let port = 0;
let script = "";
let workers: Miniflare[] = [];

beforeAll(async () => {
	echo = net.createServer((s) => s.pipe(s));
	await new Promise<void>((r) => echo.listen(0, "127.0.0.1", r));
	let at = echo.address();
	if (!at || typeof at === "string") throw new Error("no port");
	port = at.port;
	let built = await Bun.build({
		entrypoints: [join(import.meta.dir, "index.ts")],
		target: "browser",
		format: "esm",
		external: ["cloudflare:sockets"],
		conditions: ["workerd", "worker", "browser"],
	});
	if (!built.success)
		throw new AggregateError(built.logs, "Worker build failed");
	script = await built.outputs[0]!.text();
});

afterAll(async () => {
	echo.close();
	for (let mf of workers) await mf.dispose();
});

async function start(dev: boolean) {
	let mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script,
			compatibilityDate: "2026-11-20",
			d1Databases: ["DB"],
			bindings: {
				...KEYS,
				WEB_ORIGIN: WEB,
				...(dev ? { LOCAL_DEV: "1" } : {}),
			},
		}),
	);
	workers.push(mf);
	let base = String(await mf.ready).replace(/\/$/, "");
	let db = await mf.getD1Database("DB");
	let sql = await readFile(
		join(import.meta.dir, "../../api/migrations/0001_init.sql"),
		"utf8",
	);
	for (let statement of sql
		.split(";")
		.map((s) => s.trim())
		.filter(Boolean))
		await db.prepare(statement).run();
	return { mf, db, url: base.replace(/^http/, "ws") + "/" };
}

function token(sub = "42", plan = "free"): Promise<string> {
	return auth.sign(KEYS, "access", sub, 900, { plan, login: "ripley" });
}

async function usage(
	db: Awaited<ReturnType<Miniflare["getD1Database"]>>,
	key: string,
): Promise<number> {
	for (let i = 0; i < 50; i++) {
		let row = await db
			.prepare("SELECT bytes FROM usage WHERE key = ?1")
			.bind(key)
			.first<{ bytes: number }>();
		if (row) return row.bytes;
		await Bun.sleep(20);
	}
	return 0;
}

describe("egress", () => {
	test("needs a signed-in user's access token", async () => {
		let { url } = await start(true);
		await expect(wisp.connect(url)).rejects.toMatchObject({
			reason: wisp.Reason.AuthRequired,
		});
		await expect(
			wisp.connect(url, { auth: { user: "t", password: "nope" } }),
		).rejects.toMatchObject({
			reason: wisp.Reason.BadPassword,
		});
		await expect(
			wisp.connect(url, {
				auth: { user: "t", password: await token("1", "ci") },
			}),
		).rejects.toMatchObject({ reason: wisp.Reason.BadPassword });
		await expect(wisp.connect(url, { version: 1 })).rejects.toMatchObject({
			reason: wisp.Reason.AuthRequired,
		});
	});

	test("carries a stream and saves its bytes when the session ends", async () => {
		let { db, url } = await start(true);
		let c = await wisp.connect(url, {
			auth: { user: "t", password: await token() },
		});
		expect(c.motd).toBe("cryosleep egress: ports 22, 80, 443, 1 GB a day");
		let s = c.tcp("127.0.0.1", port);
		let reader = s.readable.getReader();
		await s.writable.getWriter().write(new TextEncoder().encode("hello"));
		expect(new TextDecoder().decode((await reader.read()).value)).toBe("hello");
		c.close();
		await c.closed;
		expect(await usage(db, "egress:gh:42")).toBe(10);
		expect(await usage(db, "egress")).toBe(10);
	});

	test("stops a stream at the daily quota", async () => {
		let { db, url } = await start(true);
		await db
			.prepare(
				"INSERT INTO usage (key, day, count, bytes) VALUES (?1, ?2, 0, ?3)",
			)
			.bind(
				"egress:gh:7",
				limits.today(),
				limits.LIMITS.free.egressPerDay - 100,
			)
			.run();
		let c = await wisp.connect(url, {
			auth: { user: "t", password: await token("7") },
		});
		let s = c.tcp("127.0.0.1", port);
		void s.readable.pipeTo(new WritableStream()).catch(() => {});
		await s.writable.getWriter().write(new Uint8Array(500));
		expect(await s.closed).toBe(wisp.Reason.Throttled);
		c.close();
	});

	test("allows only public hosts on ports 22, 80 and 443, and only from the web app", async () => {
		let { mf, url } = await start(false);
		let c = await wisp.connect(url, {
			auth: { user: "t", password: await token() },
		});
		expect(await c.tcp("example.com", 25).closed).toBe(wisp.Reason.Blocked);
		expect(await c.tcp("127.0.0.1", 443).closed).toBe(wisp.Reason.Blocked);
		expect(await c.tcp("10.0.0.1", 80).closed).toBe(wisp.Reason.Blocked);
		c.close();
		let foreign = await mf.dispatchFetch(url.replace(/^ws/, "http"), {
			headers: { origin: "https://evil.example", upgrade: "websocket" },
		});
		expect(foreign.status).toBe(403);
	});
});
