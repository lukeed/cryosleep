import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { convertV4MiniflareOptions, Miniflare } from "miniflare";

import { API, TOKEN_SECRET, WEB } from "../../api/src/testing";

export type Worker = {
	mf: Miniflare;
	/** The Wisp URL, ws://. */
	url: string;
	db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
	dispose(): Promise<void>;
};

let bundle: Promise<string> | undefined;

function script(): Promise<string> {
	bundle ??= (async () => {
		let built = await Bun.build({
			entrypoints: [join(import.meta.dir, "index.ts")],
			target: "browser",
			format: "esm",
			external: ["cloudflare:sockets"],
			conditions: ["workerd", "worker", "browser"],
		});
		if (!built.success)
			throw new AggregateError(built.logs, "Worker build failed");
		return built.outputs[0]!.text();
	})();
	return bundle;
}

/**
 * The TCP worker in Miniflare with a fresh D1. It checks tokens from the API
 * test worker. `local` sets LOCAL_DEV: localhost origins, local destinations
 * and any port.
 *
 * @example
 * 	let t = await worker({ local: true });
 * 	let c = await wisp.connect(t.url, { auth });
 */
export async function worker(
	options: { local?: boolean } = {},
): Promise<Worker> {
	let mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: await script(),
			compatibilityDate: "2026-11-20",
			d1Databases: ["DB"],
			bindings: {
				TOKEN_SECRET,
				API_ORIGIN: API,
				WEB_ORIGIN: WEB,
				...(options.local ? { LOCAL_DEV: "1" } : {}),
			},
		}),
	);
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
	return {
		mf,
		db,
		url: base.replace(/^http/, "ws") + "/",
		dispose: () => mf.dispose(),
	};
}
