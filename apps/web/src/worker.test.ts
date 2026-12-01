import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { convertV4MiniflareOptions, Miniflare } from "miniflare";

setDefaultTimeout(60_000);

let root = join(import.meta.dir, "..");
let dir = "";
let mf: Miniflare;
let base = "";
let sent: { url: string; auth: string | null; body: string }[] = [];

beforeAll(async () => {
	dir = await mkdtemp(join(tmpdir(), "cryosleep-web-worker-"));
	await cp(join(root, "index.html"), join(dir, "index.html"));
	await mkdir(join(dir, "distros"));
	await writeFile(join(dir, "distros/local.erofs"), new Uint8Array(64));
	let built = await Bun.build({
		entrypoints: [join(root, "worker.ts")],
		target: "browser",
		format: "esm",
	});
	if (!built.success)
		throw new AggregateError(built.logs, "Worker build failed");
	mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: await built.outputs[0]!.text(),
			compatibilityDate: "2026-11-20",
			r2Buckets: ["DISTROS"],
			bindings: { CROWNE_SITE: "site-1", CROWNE_KEY: "crw_live_test" },
			outboundService: async (request: Request) => {
				sent.push({
					url: request.url,
					auth: request.headers.get("authorization"),
					body: await request.text(),
				});
				return Response.json({ ok: true }, { status: 202 });
			},
			assets: {
				directory: dir,
				binding: "ASSETS",
				run_worker_first: [
					"/distros/*",
					"/demos/*",
					"/b/*",
					"/d/*",
					"/r",
					"/e",
				],
				routerConfig: { has_user_worker: true },
				assetConfig: { not_found_handling: "single-page-application" },
			},
		}),
	);
	base = String(await mf.ready).replace(/\/$/, "");
	let bucket = await mf.getR2Bucket("DISTROS");
	await bucket.put(
		"0.2.0-261127-3b71fa5/alpine.erofs",
		Uint8Array.from({ length: 64 }, () => 7),
	);
	await bucket.put(
		"0.2.0-261127-3b71fa5/distros.json",
		JSON.stringify({ distros: [{ name: "alpine", file: "alpine.erofs" }] }),
	);
	await bucket.put(
		"alpine.erofs",
		Uint8Array.from({ length: 4096 }, (_, i) => i % 256),
	);
});

afterAll(async () => {
	await mf?.dispose();
	if (dir) await rm(dir, { recursive: true, force: true });
});

function meta(html: string, key: string): string | undefined {
	let m = new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`).exec(
		html,
	);
	return m?.[1];
}

describe("web worker", () => {
	test("gives pod and invite links their own preview, and leaves the rest alone", async () => {
		let pod = await (
			await mf.dispatchFetch(`${base}/b/abcdefghijklmnopqrstuv`)
		).text();
		expect(meta(pod, "og:title")).toBe("Someone sent you a machine");
		expect(meta(pod, "twitter:image")).toBe(`${base}/og/pod.png`);
		expect(meta(pod, "og:url")).toBe(`${base}/b/abcdefghijklmnopqrstuv`);
		expect(pod).toContain(
			"<title>Someone sent you a machine · cryosleep</title>",
		);

		let room = await (await mf.dispatchFetch(`${base}/r`)).text();
		expect(meta(room, "og:title")).toBe("You are invited to a machine");
		expect(meta(room, "og:image")).toBe(`${base}/og/room.png`);

		let home = await (await mf.dispatchFetch(`${base}/`)).text();
		expect(meta(home, "og:title")).toBe("Freeze it here. Wake it there.");
		expect(meta(home, "og:image")).toBe("https://cryosleep.dev/og/site.png");
	});

	test("serves distro images from R2 in ranges, and never the app's page for a missing one", async () => {
		let part = await mf.dispatchFetch(`${base}/distros/alpine.erofs`, {
			headers: { range: "bytes=100-199" },
		});
		expect(part.status).toBe(206);
		expect(part.headers.get("content-range")).toBe("bytes 100-199/4096");
		expect([...new Uint8Array(await part.arrayBuffer())].slice(0, 3)).toEqual([
			100, 101, 102,
		]);

		let versioned = await mf.dispatchFetch(
			`${base}/distros/0.2.0-261127-3b71fa5/alpine.erofs`,
			{ headers: { range: "bytes=0-9" } },
		);
		expect(versioned.status).toBe(206);
		expect([...new Uint8Array(await versioned.arrayBuffer())][0]).toBe(7);
		expect(
			(await mf.dispatchFetch(`${base}/distros/0.9.9-x/alpine.erofs`)).status,
		).toBe(404);

		let local = await mf.dispatchFetch(`${base}/distros/local.erofs`);
		expect(local.status).toBe(200);
		expect((await local.arrayBuffer()).byteLength).toBe(64);

		let missing = await mf.dispatchFetch(`${base}/distros/debian.erofs`);
		expect(missing.status).toBe(404);
		expect(await missing.text()).toBe("No such distro");
	});

	test("serves each version's distro index from R2, so builds read images from this site", async () => {
		let index = await mf.dispatchFetch(
			`${base}/distros/0.2.0-261127-3b71fa5/distros.json`,
		);
		expect(index.status).toBe(200);
		expect(index.headers.get("content-type")).toBe("application/json");
		expect(await index.json()).toEqual({
			distros: [{ name: "alpine", file: "alpine.erofs" }],
		});

		let unknown = await mf.dispatchFetch(
			`${base}/distros/0.9.9-x/distros.json`,
		);
		expect(unknown.status).toBe(404);
		expect(await unknown.text()).toBe("No such distro");
	});

	test("serves demo pods from R2 in ranges, cached for good, and their pages with a preview", async () => {
		let bucket = await mf.getR2Bucket("DISTROS");
		await bucket.put(
			"demos/pod-0123456789abcdef.pod",
			Uint8Array.from({ length: 2048 }, (_, i) => i % 251),
		);
		let part = await mf.dispatchFetch(
			`${base}/demos/pod-0123456789abcdef.pod`,
			{
				headers: { range: "bytes=10-19" },
			},
		);
		expect(part.status).toBe(206);
		expect(part.headers.get("content-range")).toBe("bytes 10-19/2048");
		expect(part.headers.get("cache-control")).toContain("immutable");
		expect([...new Uint8Array(await part.arrayBuffer())][0]).toBe(10);

		let missing = await mf.dispatchFetch(
			`${base}/demos/pod-fedcba9876543210.pod`,
		);
		expect(missing.status).toBe(404);
		expect(await missing.text()).toBe("No such demo");
		let odd = await mf.dispatchFetch(`${base}/demos/../alpine.erofs`);
		expect(odd.headers.get("content-type")).not.toBe(
			"application/octet-stream",
		);

		let page = await (await mf.dispatchFetch(`${base}/d/blackbox`)).text();
		expect(meta(page, "og:title")).toBe("A demo machine, ready to restore");
		let crew = await (await mf.dispatchFetch(`${base}/d/crew`)).text();
		expect(meta(crew, "og:title")).toBe("Two seats, one machine");
	});

	test("forwards analytics events to crowne with the site's key, from its own path", async () => {
		let res = await mf.dispatchFetch(`${base}/e`, {
			method: "POST",
			body: JSON.stringify([
				{ n: "thaw", u: `${base}/`, p: { from: "landing" } },
			]),
			headers: { "content-type": "application/json" },
		});
		expect(res.status).toBe(202);
		expect(sent).toHaveLength(1);
		expect(sent[0]!.url).toBe("https://in.crowne.io/v1/events?site=site-1");
		expect(sent[0]!.auth).toBe("Bearer crw_live_test");
		expect(sent[0]!.body).toContain('"thaw"');
		expect((await mf.dispatchFetch(`${base}/e`)).status).toBe(405);

		sent = [];
		await mf.dispatchFetch(`${base}/e`, {
			method: "POST",
			body: JSON.stringify([
				{
					n: "pageview",
					u: `${base}/b/abcdefghijklmnopqrstuv#AGE-SECRET-KEY-1SECRET`,
					r: "https://cryosleep.dev/b/zzz#AGE-SECRET-KEY-1OTHER",
				},
			]),
		});
		expect(sent[0]!.body).not.toContain("AGE-SECRET-KEY");
		expect(sent[0]!.body).not.toContain("abcdefghijklmnopqrstuv");
		expect(JSON.parse(sent[0]!.body)[0]).toMatchObject({
			u: `${base}/b/:id`,
			r: "https://cryosleep.dev/b/:id",
		});
		let junk = await mf.dispatchFetch(`${base}/e`, {
			method: "POST",
			body: "not json",
		});
		expect(junk.status).toBe(400);
	});
});
