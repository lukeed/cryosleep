import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as blackbox from "@cryosleep/blackbox";
import * as pod from "@cryosleep/pod";
import * as shuttle from "@cryosleep/shuttle";
import { chromium } from "playwright";
import { createKernel } from "unkernel";
import { build, createServer, preview } from "vite";

import { worker } from "../../api/src/testing";
import * as tcp from "../../tcp/src/testing";

import { settled } from "../../../testing/vm";
import { alpine, bug, counter, FROZEN, starboard } from "../demos/build";
import image from "./distro.json";
import { DEMOS } from "./lib/demos";

import type { Pod } from "@cryosleep/pod";
import type { Browser, Locator, Page } from "playwright";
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
/** The build whose images sat at the top of /distros/ before versioned paths. */
const OLD = "0.2.0-261127-3b71fa5";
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
	await copyFile(
		join(out, `distros/${OLD}/alpine.erofs`),
		join(out, "distros/alpine.erofs"),
	);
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

/**
 * A new browser page at `url`, signed in as ripley through the API's refresh
 * cookie.
 */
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

/**
 * Waits until the terminal echoes what is typed: right after a thaw, the first
 * keys can arrive before the session is attached.
 */
async function ready(page: Page): Promise<void> {
	let tag = crypto.randomUUID().slice(0, 6);
	for (let i = 1; i <= 10; i++) {
		await type(page, `echo ready-${tag}-$((${i}*7))\n`);
		let ok = await page
			.waitForFunction(
				(n) =>
					(
						[
							...document.querySelectorAll<HTMLElement>(
								".screen-panel .xterm-rows",
							),
						].find((e) => e.offsetParent !== null)?.textContent ?? ""
					).includes(n),
				`ready-${tag}-${i * 7}`,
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
					[
						...document.querySelectorAll<HTMLElement>(
							".screen-panel .xterm-rows",
						),
					].find((e) => e.offsetParent !== null)?.textContent ?? "",
				),
			pattern.source,
			{ timeout: 60_000 },
		);
	} catch (err) {
		let text = await page
			.locator(".screen-panel:visible .xterm-rows")
			.first()
			.innerText()
			.catch(() => "(no terminal)");
		throw new Error(`waited for ${pattern} on screen:\n${text.slice(-1500)}`, {
			cause: err,
		});
	}
}

async function type(page: Page, text: string): Promise<void> {
	await page.locator(".screen-panel:visible .xterm").first().click();
	await page.keyboard.type(text);
}

/** Waits for `pattern` in one seat's terminal on the crew page. */
async function seen(seat: Locator, pattern: RegExp): Promise<void> {
	await seat
		.locator(".xterm-rows")
		.filter({ hasText: pattern })
		.waitFor({ timeout: 60_000 });
}

async function typeIn(seat: Locator, text: string): Promise<void> {
	await seat.locator(".xterm").click();
	await seat.page().keyboard.type(text);
}

/** The terminal on screen: the active tab's. */
function shown(page: Page): Locator {
	return page.locator(".screen-panel:visible .xterm-rows").first();
}

/** Waits for `pattern` in the terminal on screen. */
async function onScreen(page: Page, pattern: RegExp): Promise<void> {
	await shown(page)
		.filter({ hasText: pattern })
		.waitFor({ timeout: 60_000 })
		.catch(async (err: unknown) => {
			throw new Error(
				`waited for ${pattern} on screen:\n${(await shown(page).innerText()).slice(-1500)}`,
				{ cause: err },
			);
		});
}

/** Types into the terminal on screen. */
async function typeShown(page: Page, text: string): Promise<void> {
	await page.locator(".screen-panel:visible .xterm").first().click();
	await page.keyboard.type(text);
}

/**
 * The real demo pod `name`, made by the same builder as `bun run demos` and
 * frozen against this test site's distro, restored on its page.
 */
async function real(
	name: string,
	build: (web: string) => Promise<Pod>,
): Promise<Page> {
	let sealed = await pod.seal(await build(origin), DEMOS[name]!.key);
	let bytes = new Uint8Array(await new Response(sealed.stream).arrayBuffer());
	let page = await open(`${origin}/`);
	await page.route(`**/demos/${DEMOS[name]!.file}`, (route) =>
		route.fulfill({ body: Buffer.from(bytes) }),
	);
	await page.goto(`${origin}/d/${name}`);
	await page.getByRole("button", { name: "Restore", exact: true }).click();
	await shown(page).waitFor({ timeout: 60_000 });
	return page;
}

/**
 * A demo pod like `bun run demos` makes, sealed with the key the site ships for
 * `name`.
 */
async function demo(name: string, line: string): Promise<Uint8Array> {
	let vm = await createKernel({
		distro: `${origin}${image.path}`,
		memoryMiB: 256,
	});
	await vm.exec("true");
	let pty = await vm.spawn(undefined, [], {
		detachable: true,
		cols: 80,
		rows: 24,
	});
	let reader = pty.output.getReader();
	void (async () => {
		while (!(await reader.read()).done);
	})();
	await pty.write(`echo ${line}\r`);
	await Bun.sleep(500);
	let p = await shuttle.suspend(vm, {
		distro: {
			name: image.name,
			url: `https://cryosleep.dev${image.path}`,
			sha256: image.sha256,
			size: image.size,
		},
	});
	let sealed = await pod.seal(p, DEMOS[name]!.key);
	return new Uint8Array(await new Response(sealed.stream).arrayBuffer());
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
		await a.getByRole("button", { name: "Create link" }).click();
		let field = a.getByLabel("Share link");
		await field.waitFor({ timeout: 120_000 });
		let link = await field.inputValue();
		expect(link).toMatch(
			new RegExp(`^${origin}/b/[\\w-]{22}#AGE-SECRET-KEY-1`),
		);

		let b = await open(link);
		await b.waitForSelector("dl");
		expect(await b.locator("dl").innerText()).toContain("alpine");
		await b.getByRole("button", { name: "Restore", exact: true }).click();
		await b.waitForSelector(".xterm-rows", { timeout: 120_000 });
		await screen(b, /⇒/);
		await type(b, "echo fre''sh\n");
		await screen(b, /fresh/);
		await type(b, "cat ~/note; pwd\n");
		await screen(b, /frozen-42[\s\S]*\/tmp/);
		await b.getByRole("button", { name: "Share" }).click();
		let sheet = await b
			.getByRole("dialog", { name: "Share a copy" })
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
					{ ref: "Create link", action: "press" },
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
			await a.getByRole("button", { name: "Create link" }).click();
			let field = a.getByLabel("Share link");
			await field.waitFor({ timeout: 120_000 });
			let link = await field.inputValue();

			let b = await signedIn(link);
			await b
				.getByText("A machine always restores with network disabled.")
				.waitFor();
			await b.getByRole("button", { name: "Restore", exact: true }).click();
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

	test("the ecosystem lists every package, and a demo link thaws its machine with what to try", async () => {
		let bytes = await demo("blackbox", "demo-$((40+2))");
		let page = await open(`${origin}/`);
		expect(await page.locator(".package").count()).toBe(8);
		let demos = page.locator(".demo-link");
		expect(
			await demos.evaluateAll((els) => els.map((e) => e.getAttribute("href"))),
		).toEqual([
			"/d/pod",
			"/d/blackbox",
			"/d/shuttle",
			"/d/crew",
			"/d/crew",
			"/d/preflight",
		]);
		expect(await demos.first().innerText()).toMatch(/^DEMO/);

		await page.route(`**/demos/${DEMOS.blackbox!.file}`, (route) =>
			route.fulfill({ body: Buffer.from(bytes) }),
		);
		await page.goto(`${origin}/d/blackbox`);
		await page
			.getByRole("heading", { name: "A bug, sent as a link" })
			.waitFor();
		await page.getByRole("button", { name: "What memory means" }).click();
		await page.getByText("This tab sets that much aside").waitFor();
		await page.keyboard.press("Escape");
		await page.getByRole("button", { name: "Restore", exact: true }).click();
		await screen(page, /demo-42/);
		await page.getByText("Read BUG.md, then open total.sh in vi.").waitFor();
		await ready(page);

		await page.goto(`${origin}/d/nope`);
		await page.getByText("There is no demo by that name.").waitFor();
		expect(errors).toEqual([]);
	});

	test("two seats share one machine through a crew room, see who types, and hand it over", async () => {
		let page = await signedIn(`${origin}/d/crew`);
		await page
			.context()
			.grantPermissions(["clipboard-read", "clipboard-write"]);
		let one = page.getByRole("region", { name: "Seat 1" });
		let two = page.getByRole("region", { name: "Seat 2" });
		await one.getByRole("button", { name: "Start the machine" }).click();
		await seen(one, /⇒/);
		await typeIn(one, "echo before-$((2*2))\n");
		await seen(one, /before-4/);

		await two.getByRole("button", { name: "Copy its link" }).click();
		let link = await two.getByLabel("Invite link").inputValue();
		expect(link).toMatch(new RegExp(`^${origin}/r#AGE-SECRET-KEY-1`));
		let other = await open(link);
		await other.getByRole("button", { name: "Join" }).click();
		await screen(other, /before-4/);

		let started = Date.now();
		await two.getByRole("button", { name: "Join as seat 2" }).click();
		await two
			.getByRole("progressbar", { name: /Connecting|Opening a room/ })
			.waitFor();
		expect(await two.getByLabel("Invite link").count()).toBe(0);
		await seen(two, /before-4/);
		expect(Date.now() - started).toBeLessThan(5000);
		await typeIn(two, "echo from-seat-$((1+1))");
		await one.getByText("seat 2 is typing").waitFor();
		await page.keyboard.press("Enter");
		await seen(one, /from-seat-2/);
		await screen(other, /from-seat-2/);

		await one.getByRole("button", { name: "Transfer" }).click();
		await two
			.getByRole("button", { name: "Transfer" })
			.waitFor({ timeout: 60_000 });
		await seen(one, /⇒/);
		await typeIn(one, "echo after-$((3*3))\n");
		await seen(two, /after-9/);
		expect(errors).toEqual([]);
	});

	test("a hand-off the receiver can't resume leaves the machine with its host", async () => {
		let page = await signedIn(`${origin}/d/crew`);
		let one = page.getByRole("region", { name: "Seat 1" });
		let two = page.getByRole("region", { name: "Seat 2" });
		await one.getByRole("button", { name: "Start the machine" }).click();
		await seen(one, /⇒/);
		await typeIn(one, "echo kept-$((5*5))\n");
		await seen(one, /kept-25/);
		await two.getByRole("button", { name: "Join as seat 2" }).click();
		await seen(two, /kept-25/);

		await page.evaluate(() => {
			Object.assign(WebAssembly, {
				instantiate: () => Promise.reject(new Error("out of memory")),
			});
		});
		await one.getByRole("button", { name: "Transfer" }).click();
		await page.getByText(/The hand-off failed/).waitFor({ timeout: 60_000 });
		await one.getByRole("button", { name: "Transfer" }).waitFor();
		await seen(one, /kept-25/);
		await typeIn(one, "echo still-$((6*7))\n");
		await seen(one, /still-42/);
		await seen(two, /still-42/);
		expect(errors).toEqual([]);
	});

	test("the shuttle demo moves a running machine, shows its link as a QR code, and can resume it here too", async () => {
		let bytes = await demo("shuttle", "moving-$((5*5))");
		let page = await signedIn(`${origin}/`);
		await page.route(`**/demos/${DEMOS.shuttle!.file}`, (route) =>
			route.fulfill({ body: Buffer.from(bytes) }),
		);
		await page.goto(`${origin}/d/shuttle`);
		await page.getByRole("button", { name: "Restore", exact: true }).click();
		await screen(page, /moving-25/);
		await page.getByText("Press Move, then Stop and move.").waitFor();
		await page.getByRole("button", { name: "Move" }).click();
		await page.getByRole("button", { name: "Stop and move" }).click();
		let qr = page.getByRole("img", { name: "Code to scan with a phone" });
		await qr.waitFor({ timeout: 120_000 });
		expect(await qr.locator("svg").count()).toBe(1);
		let link = await page
			.getByRole("link", { name: "Open link" })
			.getAttribute("href");
		expect(link).toMatch(
			new RegExp(`^${origin}/b/[\\w-]{22}#AGE-SECRET-KEY-1`),
		);

		let b = await open(link!);
		await b.getByRole("button", { name: "Restore", exact: true }).click();
		await screen(b, /moving-25/);

		await page.getByText("This starts a second copy in this tab").waitFor();
		await page.getByRole("button", { name: "Run a copy here" }).click();
		await screen(page, /moving-25/);
		await type(page, "\x03");
		await ready(page);
		expect(errors).toEqual([]);
	});

	test("after a hand-off, the old host views the crew's machine and can resume its own copy", async () => {
		let host = await signedIn(`${origin}/`);
		await host
			.context()
			.grantPermissions(["clipboard-read", "clipboard-write"]);
		await host.getByRole("button", { name: "Try it now" }).click();
		await screen(host, /⇒/);
		await ready(host);
		await type(host, "echo mine-$((4*4))\n");
		await screen(host, /mine-16/);
		await host.getByRole("button", { name: "Invite" }).click();
		await host.getByRole("button", { name: "Create invite link" }).click();
		let link = await host.getByLabel("Invite link").inputValue();

		let noJspi = await browser.newContext({
			viewport: { width: 1280, height: 800 },
		});
		await noJspi.addInitScript(() => {
			Reflect.deleteProperty(WebAssembly, "Suspending");
		});
		let watcher = await noJspi.newPage();
		await watcher.goto(link);
		await watcher.getByLabel("Your name").fill("lambert");
		await watcher.getByRole("button", { name: "Join" }).click();
		await screen(watcher, /mine-16/);
		await host.getByRole("button", { name: "Transfer" }).click();
		let watcherItem = host.getByRole("menuitem", {
			name: /browser can't run it/,
		});
		await watcherItem.waitFor();
		expect(await watcherItem.getAttribute("aria-disabled")).toBe("true");
		await host.keyboard.press("Escape");

		let taker = await open(link);
		await taker.getByLabel("Your name").fill("kane");
		await taker.getByRole("button", { name: "Join" }).click();
		await screen(taker, /mine-16/);
		await host.getByRole("button", { name: "Transfer" }).click();
		await host.getByRole("menuitem", { name: "kane", exact: true }).click();
		await taker.getByRole("button", { name: "Transfer" }).waitFor({
			timeout: 60_000,
		});
		await screen(host, /mine-16/);
		await host.getByText("kane has the machine.").waitFor();
		await ready(taker);
		await type(taker, "echo theirs-$((7*7))\n");
		await screen(host, /theirs-49/);

		await host.getByRole("button", { name: "Run a copy here" }).click();
		await host.getByRole("button", { name: "Invite" }).waitFor({
			timeout: 60_000,
		});
		await ready(host);
		await type(host, "echo back-$((8*8))\n");
		await screen(host, /back-64/);
		await screen(taker, /theirs-49/);
		expect(errors).toEqual([]);
		await noJspi.close();
	});

	test("says up front when a browser can't run machines, and why", async () => {
		let context = await browser.newContext({
			viewport: { width: 1280, height: 800 },
		});
		await context.addInitScript(() => {
			Reflect.deleteProperty(WebAssembly, "Suspending");
		});
		let page = await context.newPage();
		await page.goto(`${origin}/`);
		await page.getByText("This browser can't run a machine.").waitFor();
		expect(
			await page.getByRole("button", { name: "Try it now" }).isDisabled(),
		).toBe(true);

		await page.goto(`${origin}/d/pod`);
		await page.getByText("This browser can't run a machine.").waitFor();
		expect(
			await page
				.getByRole("button", { name: "Restore", exact: true })
				.isDisabled(),
		).toBe(true);
		await context.close();
	});

	test("the pod demo keeps counting, then its steps work", async () => {
		let page = await real("pod", async (web) =>
			counter(await alpine(web), FROZEN, "frozen mid-command"),
		);
		await onScreen(page, /counting: \d+/);
		let at = async () => {
			let text = (await shown(page).innerText()).trim();
			return Number(/counting: (\d+)\s*$/.exec(text)?.[1] ?? 0);
		};
		let first = await at();
		await page.waitForTimeout(2500);
		expect(await at()).toBeGreaterThan(first);
		await typeShown(page, "\x03");
		await ready(page);
		await typeShown(page, "ls; cat README\n");
		await onScreen(page, /README[\s\S]*frozen mid-command/);
		expect(errors).toEqual([]);
	});

	test("the blackbox demo shows the failing test, and the fix makes it pass", async () => {
		let page = await real("blackbox", async (web) => bug(await alpine(web)));
		await onScreen(page, /FAIL {2}expected 60, got 50/);
		await ready(page);
		await typeShown(page, "cat BUG.md\n");
		await onScreen(page, /The checkout total is wrong/);
		await typeShown(
			page,
			"sed -i 's/NR > 1/NR >= 1/' total.sh && sh test.sh\n",
		);
		await onScreen(page, /PASS {2}the total is 60/);
		expect(errors).toEqual([]);
	});

	test("the preflight demo serves its page on 8080, and a rebuild changes it", async () => {
		let page = await real("preflight", starboard);
		let tabs = page.getByRole("tab");
		await tabs.nth(1).waitFor({ timeout: 60_000 });
		expect(await tabs.count()).toBe(2);
		await onScreen(page, /serving dist\/ on http:\/\/localhost:8080/);
		await tabs.nth(1).click();
		await ready(page);
		await typeShown(page, "wget -qO- localhost:8080; echo wget-exit-$?\n");
		await onScreen(
			page,
			/Pull request #12: add a dark theme[\s\S]*wget-exit-0/,
		);
		expect(await shown(page).innerText()).not.toContain("wget:");
		await typeShown(
			page,
			"sed -i 's/dark theme/light theme/' src/index.html && sh build.sh && wget -qO- localhost:8080\n",
		);
		await onScreen(page, /add a light theme/);
		await tabs.nth(0).click();
		await onScreen(page, /GET \//);
		expect(errors).toEqual([]);
	});

	test("shares without a sign-in or a human check, and says when and why a daily limit stops it", async () => {
		let page = await open(`${origin}/`);
		await page.getByRole("button", { name: "Try it now" }).click();
		await screen(page, /⇒/);
		await ready(page);
		await page.getByRole("button", { name: "Share" }).click();
		await page.getByRole("button", { name: "Create link" }).click();
		await page.getByLabel("Share link").waitFor({ timeout: 120_000 });
		expect(await page.locator(".check-float iframe").count()).toBe(0);
		await page.keyboard.press("Escape");

		let resets = new Date(Date.now() + 3600_000).toISOString();
		await page.route("**/api/pods", (route) =>
			route.fulfill({
				status: 429,
				contentType: "application/json",
				body: JSON.stringify({
					error:
						"You reached today's limit of 5 uploads. Sign in for 50 a day.",
					code: "limit",
					what: "uploads",
					limit: 5,
					resets,
					signIn: true,
				}),
			}),
		);
		await page.getByRole("button", { name: "Move" }).click();
		await page.getByRole("button", { name: "Stop and move" }).click();
		let toastBox = page.locator('[data-slot="toast-title"]', {
			hasText: "The machine did not move",
		});
		await toastBox.waitFor();
		await page
			.locator('[data-slot="toast-description"]', {
				hasText: /limit of 5 uploads\. Sign in for 50 a day\. It resets at/,
			})
			.waitFor();
		await type(page, "echo still-here-$((3*3))\n");
		await screen(page, /still-here-9/);
		errors = errors.filter((e) => !e.includes("429"));
		expect(errors).toEqual([]);
	});

	test("a visitor who isn't signed in opens a free room, with no human check", async () => {
		let page = await open(`${origin}/d/crew`);
		let one = page.getByRole("region", { name: "Seat 1" });
		let two = page.getByRole("region", { name: "Seat 2" });
		await one.getByRole("button", { name: "Start the machine" }).click();
		await seen(one, /⇒/);
		await two.getByRole("button", { name: "Join as seat 2" }).click();
		await seen(two, /⇒/);
		expect(await page.locator(".check-float iframe").count()).toBe(0);
		expect(await two.getByText("Waiting for the human check").count()).toBe(0);
		expect(errors).toEqual([]);
	});

	test("a link made before versioned distros restores on the build that froze it", async () => {
		let version = OLD;
		let old = await import("unkernel-0.2.0-261127-3b71fa5");
		let url = `${origin}/distros/alpine.erofs`;
		let bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
		let vm = await old.createKernel({ distro: url, memoryMiB: 256 });
		await vm.exec("sh", ["-c", "echo old-build-$((6*7)) > /tmp/note"]);
		await settled(vm);
		let snapshot = await vm.snapshot({ stop: true, dropCaches: true });
		let frozen = pod.create(snapshot, {
			unkernel: version,
			distro: {
				name: "alpine",
				url,
				sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
				size: bytes.length,
			},
		});
		expect(frozen.manifest.kernel.unkernel).toBe(version);
		let shared = await blackbox.share(frozen, { api: w.base, web: origin });

		let page = await open(shared.url);
		let kernels: string[] = [];
		page.on("request", (r) => {
			if (/\/unkernel-[\w-]+\.wasm$/.test(r.url())) kernels.push(r.url());
		});
		await page.getByRole("button", { name: "Restore", exact: true }).click();
		await page
			.locator(".xterm-rows, .error")
			.first()
			.waitFor({ timeout: 60_000 });
		expect(await page.locator(".error").allInnerTexts()).toEqual([]);
		await ready(page);
		await type(page, "cat /tmp/note\n");
		await screen(page, /old-build-42/);
		expect(kernels).toHaveLength(1);
		let fetched = await (await fetch(kernels[0]!)).arrayBuffer();
		let wanted = Bun.file(
			require.resolve("unkernel-0.2.0-261127-3b71fa5/unkernel.wasm"),
		);
		expect(fetched.byteLength).toBe(wanted.size);
		expect(errors).toEqual([]);
	});

	test("explains a link without its key", async () => {
		let page = await open(`${origin}/b/aaaaaaaaaaaaaaaaaaaaaa`);
		await page.waitForSelector(".error");
		expect(await page.locator(".error").innerText()).toContain(
			"missing its key",
		);
	});
});
