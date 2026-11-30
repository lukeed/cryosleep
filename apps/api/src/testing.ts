import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { convertV4MiniflareOptions, Miniflare } from "miniflare";

export const API = "https://api.cryosleep.dev";

export const WEB = "https://cryosleep.dev";

/** The HMAC key the test workers sign and check tokens with. */
export const TOKEN_SECRET = "test-token-secret-0123456789abcdef";

export type Outbound = (
	request: Request,
) => Response | undefined | Promise<Response | undefined>;

export type Worker = {
	mf: Miniflare;
	/** Miniflare's local address; the worker's own origin settings still say API. */
	base: string;
	fetch(
		path: string,
		init?: Parameters<Miniflare["dispatchFetch"]>[1],
	): ReturnType<Miniflare["dispatchFetch"]>;
	db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
	dispose(): Promise<void>;
};

let bundle: Promise<string> | undefined;

function script(): Promise<string> {
	bundle ??= (async () => {
		let result = await Bun.build({
			entrypoints: [join(import.meta.dir, "index.ts")],
			target: "browser",
			format: "esm",
			external: ["cloudflare:workers"],
			conditions: ["workerd", "worker", "browser"],
		});
		if (!result.success)
			throw new AggregateError(result.logs, "Worker build failed");
		return result.outputs[0]!.text();
	})();
	return bundle;
}

/**
 * The API worker in Miniflare with fresh D1, R2 and Durable Objects. `outbound`
 * answers the worker's own fetches.
 *
 * @example
 * 	let w = await worker((req) => Response.json({ success: true }));
 */
export async function worker(
	outbound: Outbound = () => undefined,
	env: Record<string, string> = {},
): Promise<Worker> {
	let mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: await script(),
			compatibilityDate: "2026-11-20",
			d1Databases: ["DB"],
			r2Buckets: ["PODS"],
			durableObjects: { ROOMS: { className: "Room", useSQLite: true } },
			bindings: {
				WEB_ORIGIN: WEB,
				API_ORIGIN: API,
				GITHUB_CLIENT_ID: "client-id",
				GITHUB_CLIENT_SECRET: "client-secret",
				TOKEN_SECRET,
				TURNSTILE_SECRET: "turnstile-secret",
				LOCAL_DEV: "1",
				...env,
			},
			outboundService: async (request: Request) =>
				(await outbound(request)) ??
				new Response("no mock for " + request.url, { status: 599 }),
		}),
	);
	let base = String(await mf.ready).replace(/\/$/, "");
	let db = await mf.getD1Database("DB");
	let sql = await readFile(
		join(import.meta.dir, "../migrations/0001_init.sql"),
		"utf8",
	);
	for (let statement of sql
		.split(";")
		.map((s) => s.trim())
		.filter(Boolean))
		await db.prepare(statement).run();
	return {
		mf,
		db,
		base,
		fetch: (path, init) => mf.dispatchFetch(`${base}${path}`, init),
		dispose: () => mf.dispose(),
	};
}
