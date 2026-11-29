import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium } from "playwright";
import { build, createServer, preview } from "vite";

import { worker } from "../../api/src/testing";
import * as tcp from "../../tcp/src/testing";

import type { Browser, Page } from "playwright";
import type { PreviewServer, ViteDevServer } from "vite";
import type { Worker } from "../../api/src/testing";
import type { Worker as Tcp } from "../../tcp/src/testing";

setDefaultTimeout(180_000);

let w: Worker;
let net: Tcp;
let vite: ViteDevServer;
let site: PreviewServer;
let out = "";
let browser: Browser;
let dev = "";
let origin = "";
let errors: string[] = [];

let root = join(import.meta.dir, "..");
let configFile = join(root, "vite.config.ts");

beforeAll(async () => {
	w = await worker((request) => {
		let url = new URL(request.url);
		if (url.hostname === "challenges.cloudflare.com")
			return Response.json({ success: true });
		if (url.href === "https://api.github.com/applications/client-id/token")
			return Response.json({ user: { id: 9, login: "ripley" } });
	});
	net = await tcp.worker({ local: true });
	process.env.VITE_API = w.base;
	process.env.VITE_TCP = net.url;
	out = await mkdtemp(join(tmpdir(), "cryosleep-web-"));
	await build({
		root,
		configFile,
		build: { outDir: out, emptyOutDir: true },
		logLevel: "silent",
	});
	site = await preview({
		root,
		configFile,
		build: { outDir: out },
		preview: { host: "127.0.0.1", port: 0 },
		logLevel: "silent",
	});
	origin = site.resolvedUrls!.local[0]!.replace(/\/$/, "");
	vite = await createServer({
		root,
		configFile,
		server: { host: "127.0.0.1", port: 0 },
		logLevel: "silent",
	});
	await vite.listen();
	dev = vite.resolvedUrls!.local[0]!.replace(/\/$/, "");
	browser = await chromium.launch();
});

afterAll(async () => {
	await browser?.close();
	await vite?.close();
	await site?.close();
	await w?.dispose();
	await net?.dispose();
	if (out) await rm(out, { recursive: true, force: true });
});

async function open(url: string): Promise<Page> {
	let page = await (
		await browser.newContext({ viewport: { width: 1280, height: 800 } })
	).newPage();
	page.on("pageerror", (e) => errors.push(e.message));
	page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
	await page.goto(url);
	return page;
}

function serveHost() {
	return Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: () => new Response("hello from the host"),
	});
}

/** A new browser page at `url`, signed in as ripley through the API's refresh cookie. */
async function signedIn(url: string): Promise<Page> {
	let res = await w.fetch("/auth/token", {
		method: "POST",
		body: JSON.stringify({ github_token: "gh" }),
		headers: { "content-type": "application/json" },
	});
	let body: unknown = await res.json();
	let refresh =
		typeof body === "object" && body !== null && "refresh" in body
			? String(body.refresh)
			: "";
	let context = await browser.newContext({
		viewport: { width: 1280, height: 800 },
	});
	await context.addCookies([
		{
			name: "cryosleep_refresh",
			value: refresh,
			domain: "127.0.0.1",
			path: "/auth",
			httpOnly: true,
			sameSite: "Strict",
		},
	]);
	let page = await context.newPage();
	page.on("pageerror", (e) => errors.push(e.message));
	await page.goto(url);
	await page.getByText("ripley").waitFor();
	return page;
}

/** Waits until the terminal echoes what is typed: right after a thaw, the first keys can arrive before the session is attached. */
async function ready(page: Page): Promise<void> {
	for (let i = 1; i <= 10; i++) {
		await type(page, `echo ready-$((${i}*7))\n`);
		let ok = await page
			.waitForFunction(
				(n) =>
					(document.querySelector(".xterm-rows")?.textContent ?? "").includes(
						`ready-${n}`,
					),
				i * 7,
				{ timeout: 2000 },
			)
			.then(
				() => true,
				() => false,
			);
		if (ok) return;
	}
	throw new Error("The terminal never echoed");
}

async function screen(page: Page, pattern: RegExp): Promise<void> {
	try {
		await page.waitForFunction(
			(re) =>
				new RegExp(re).test(
					document.querySelector(".xterm-rows")?.textContent ?? "",
				),
			pattern.source,
			{ timeout: 60_000 },
		);
	} catch (err) {
		let text = await page
			.locator(".xterm-rows")
			.innerText()
			.catch(() => "(no terminal)");
		throw new Error(`waited for ${pattern} on screen:\n${text.slice(-1500)}`, {
			cause: err,
		});
	}
}

async function type(page: Page, text: string): Promise<void> {
	await page.locator(".xterm").first().click();
	await page.keyboard.type(text);
}

describe("web", () => {
	test("thaws a machine, shares it as a link, and the link thaws the same machine elsewhere", async () => {
		let a = await open(`${origin}/`);
		await a.getByRole("button", { name: "Try it now" }).click();
		await a.waitForSelector(".xterm-rows");
		await screen(a, /⇒/);
		await type(a, "echo frozen-$((6*7)) > ~/note; cd /tmp; echo st''ored\n");
		await screen(a, /stored/);

		await a.getByRole("button", { name: "Share" }).click();
		await a.getByRole("button", { name: "Freeze a copy" }).click();
		let field = a.getByLabel("Share link");
		await field.waitFor({ timeout: 120_000 });
		let link = await field.inputValue();
		expect(link).toMatch(
			new RegExp(`^${origin}/b/[\\w-]{22}#AGE-SECRET-KEY-1`),
		);

		let b = await open(link);
		await b.waitForSelector("dl");
		expect(await b.locator("dl").innerText()).toContain("alpine");
		await b.getByRole("button", { name: "Thaw", exact: true }).click();
		await b.waitForSelector(".xterm-rows", { timeout: 120_000 });
		await screen(b, /⇒/);
		await type(b, "echo fre''sh\n");
		await screen(b, /fresh/);
		await type(b, "cat ~/note; pwd\n");
		await screen(b, /frozen-42[\s\S]*\/tmp/);
		await b.getByRole("button", { name: "Share" }).click();
		let sheet = await b
			.getByRole("dialog", { name: "Share a frozen copy" })
			.boundingBox();
		expect(sheet?.height).toBeLessThan(260);
		expect(errors).toEqual([]);
	});

	test("an assistant can find every control, and needs a person to share", async () => {
		let page = await open(`${dev}/`);
		await page.waitForFunction(() => "cryosleepAgent" in globalThis);
		await page.getByRole("button", { name: "Try it now" }).click();
		await page.waitForSelector(".xterm-rows");
		await screen(page, /⇒/);

		let labels = await page.evaluate(() => {
			let agent = (
				globalThis as unknown as {
					cryosleepAgent: {
						snapshot(): {
							label?: string;
							offPage?: boolean;
							component: string;
						}[];
					};
				}
			).cryosleepAgent;
			return agent
				.snapshot()
				.filter((e) => !e.offPage && e.component !== "more")
				.map((e) => e.label ?? "");
		});
		expect(labels.every(Boolean)).toBe(true);
		expect(labels).toEqual(
			expect.arrayContaining([
				"Terminal sessions",
				"New shell",
				"Machine actions",
				"Share",
				"Invite",
				"Move",
			]),
		);

		let run = page.evaluate(() => {
			let agent = (
				globalThis as unknown as {
					cryosleepAgent: {
						act(
							a: unknown,
						): Promise<{ ok: boolean; error?: { message: string } }>;
					};
				}
			).cryosleepAgent;
			return agent.act({
				steps: [
					{ ref: "Share", action: "press" },
					{ ref: "Freeze a copy", action: "press" },
				],
			});
		});
		await page
			.getByRole("alertdialog", { name: "Let the assistant do this?" })
			.waitFor();
		await page.getByRole("button", { name: "Allow" }).click();
		let result = await run;
		expect(result.ok, result.error?.message).toBe(true);
		let field = page.getByLabel("Share link");
		await field
			.or(page.getByText("Copy is frozen", { exact: true }))
			.first()
			.waitFor({ timeout: 120_000 });
		if (!(await field.isVisible()))
			await page.getByRole("button", { name: "Share" }).click();
		await field.waitFor();
		let link = await field.inputValue();

		let seen = await page.evaluate(() =>
			JSON.stringify(
				(
					globalThis as unknown as { cryosleepAgent: { snapshot(): unknown } }
				).cryosleepAgent.snapshot(),
			),
		);
		expect(seen).not.toContain(link.split("#")[1]!);
	});

	test("a signed-in machine reaches the network through the TCP worker", async () => {
		let host = serveHost();
		try {
			let page = await signedIn(`${origin}/`);
			await page.getByRole("button", { name: "Try it now" }).click();
			await page.waitForSelector(".xterm-rows");
			await screen(page, /⇒/);
			await type(page, `wget -qO- http://10.0.2.2:${host.port}/; echo\n`);
			await screen(page, /hello from the host/);
			expect(errors).toEqual([]);
		} finally {
			void host.stop(true);
		}
	});

	test("an opened pod thaws with network off, shows what it tries, and goes online on request", async () => {
		let host = serveHost();
		try {
			let a = await signedIn(`${origin}/`);
			await a.getByRole("button", { name: "Try it now" }).click();
			await screen(a, /⇒/);
			await a.getByRole("button", { name: "Share" }).click();
			await a.getByRole("button", { name: "Freeze a copy" }).click();
			let field = a.getByLabel("Share link");
			await field.waitFor({ timeout: 120_000 });
			let link = await field.inputValue();

			let b = await signedIn(link);
			await b
				.getByText("A machine always thaws with network disabled.")
				.waitFor();
			await b.getByRole("button", { name: "Thaw", exact: true }).click();
			await screen(b, /⇒/);
			await ready(b);
			let toggle = b.getByRole("switch", { name: "Network" });
			await toggle.waitFor();
			expect(await toggle.getAttribute("aria-checked")).toBe("false");
			await type(
				b,
				`wget -qO- http://10.0.2.2:${host.port}/; echo try-$((1+1))\n`,
			);
			await screen(b, /try-2/);
			let drawer = b.getByRole("region", { name: "What this machine does" });
			await drawer.getByText(`127.0.0.1:${host.port}`).waitFor();
			await drawer.getByText("blocked", { exact: true }).first().waitFor();
			expect(await b.locator(".xterm-rows").innerText()).not.toContain(
				"hello from the host",
			);

			await toggle.click();
			await type(b, `wget -qO- http://10.0.2.2:${host.port}/; echo\n`);
			await screen(b, /hello from the host/);
			await b.getByText("network on").waitFor();
			expect(errors).toEqual([]);
		} finally {
			void host.stop(true);
		}
	});

	test("explains a link without its key", async () => {
		let page = await open(`${origin}/b/aaaaaaaaaaaaaaaaaaaaaa`);
		await page.waitForSelector(".error");
		expect(await page.locator(".error").innerText()).toContain(
			"missing its key",
		);
	});
});
