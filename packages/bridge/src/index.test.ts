import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { createRequire } from "node:module";
import { join } from "node:path";

import { chromium } from "playwright";

import { worker } from "../../../apps/api/src/testing";

import type { Browser, Page } from "playwright";
import type { Server } from "bun";
import type { Worker } from "../../../apps/api/src/testing";

setDefaultTimeout(60_000);

const MINUTE = 60_000;

let w: Worker;
let server: Server<undefined>;
let browser: Browser;
let origin = "";

beforeAll(async () => {
	w = await worker((request) =>
		new URL(request.url).hostname === "challenges.cloudflare.com"
			? Response.json({ success: true })
			: undefined,
	);
	let build = await Bun.build({
		entrypoints: [join(import.meta.dir, "fixtures/page.ts")],
		target: "browser",
		format: "esm",
		minify: false,
	});
	if (!build.success) throw new AggregateError(build.logs, "page build failed");
	let script = await build.outputs[0]!.text();
	let wasm = Bun.file(
		createRequire(import.meta.url).resolve("unkernel/unkernel.wasm"),
	);
	server = Bun.serve({
		port: 0,
		fetch(request) {
			let { pathname } = new URL(request.url);
			if (pathname === "/page.js")
				return new Response(script, {
					headers: { "content-type": "text/javascript" },
				});
			if (pathname === "/unkernel.wasm")
				return new Response(wasm, {
					headers: { "content-type": "application/wasm" },
				});
			return new Response(
				`<!doctype html><title>bridge test</title><script type="module" src="/page.js"></script>`,
				{ headers: { "content-type": "text/html" } },
			);
		},
	});
	origin = `http://localhost:${server.port}`;
	browser = await chromium.launch();
});

afterAll(async () => {
	await browser?.close();
	server?.stop(true);
	await w?.dispose();
});

async function page(): Promise<Page> {
	let context = await browser.newContext();
	let p = await context.newPage();
	p.on("pageerror", (err) => console.error("page error:", err.message));
	await p.goto(origin);
	await p.waitForFunction(() => "cryo" in globalThis);
	return p;
}

type Cryo = {
	host(api: string, relay: string): Promise<string>;
	guest(api: string, link: string, relay: string): Promise<string>;
	ready(): boolean;
	hosting(): boolean;
	open(session?: string): Promise<string>;
	type(id: string, text: string): void;
	text(id: string): string;
	handoff(): Promise<void>;
};

declare const cryo: Cryo;

async function see(p: Page, id: string, pattern: string): Promise<void> {
	await p.waitForFunction(
		([i, re]) => new RegExp(re!).test(cryo.text(i!)),
		[id, pattern],
		{ timeout: 30_000 },
	);
}

describe("bridge", () => {
	test(
		"a guest shares the host's shell, then takes the machine over",
		async () => {
			let alice = await page();
			let bob = await page();
			let link = await alice.evaluate((api) => cryo.host(api, "auto"), w.base);
			expect(link).toMatch(new RegExp(`^${origin}/r#AGE-SECRET-KEY-1`));
			await bob.evaluate(
				([api, l]) => cryo.guest(api!, l!, "auto"),
				[w.base, link],
			);
			await bob.waitForFunction(() => cryo.ready());

			let shell = await bob.evaluate(() => cryo.open());
			await bob.evaluate(
				(id) => cryo.type(id, "export X=$((20+22)); cd /tmp; echo ready-$X\n"),
				shell,
			);
			await see(bob, shell, "ready-42");
			await alice.waitForFunction(() => cryo.ready());
			await alice.evaluate((id) => cryo.open(id), shell);
			await see(alice, shell, "ready-42");

			await alice.evaluate(() => cryo.handoff());
			await bob.waitForFunction(() => cryo.hosting(), undefined, {
				timeout: 60_000,
			});
			await bob.waitForFunction(() => cryo.ready());
			await bob.evaluate((id) => cryo.open(id), shell);
			await bob.evaluate(
				(id) => cryo.type(id, "echo moved-$X-$(pwd)\n"),
				shell,
			);
			await see(bob, shell, "moved-42-/tmp");

			await alice.waitForFunction(() => cryo.ready());
			await alice.evaluate((id) => cryo.open(id), shell);
			await see(alice, shell, "moved-42-/tmp");
		},
		3 * MINUTE,
	);

	test(
		"works through the room relay when there is no direct path",
		async () => {
			let alice = await page();
			let bob = await page();
			let link = await alice.evaluate(
				(api) => cryo.host(api, "always"),
				w.base,
			);
			await bob.evaluate(
				([api, l]) => cryo.guest(api!, l!, "always"),
				[w.base, link],
			);
			await bob.waitForFunction(() => cryo.ready());
			let shell = await bob.evaluate(() => cryo.open());
			await bob.evaluate(
				(id) => cryo.type(id, "echo relayed-$((6*7))\n"),
				shell,
			);
			await see(bob, shell, "relayed-42");
		},
		2 * MINUTE,
	);
});
