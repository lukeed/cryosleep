import { isLocal } from "@cryosleep/wisp/server";
import * as workers from "@cryosleep/wisp/workers";

import * as auth from "../../api/src/auth";
import * as limits from "../../api/src/limits";

import type { Env } from "./env";

/** SSH (git), HTTP and HTTPS: enough for package managers and git, little use to a spammer. */
const PORTS = new Set([22, 80, 443]);
/** How often a session saves what it counted, in bytes. Sessions can overshoot a quota by about this much each. */
const FLUSH = 4 * 1024 * 1024;
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/;

/** Adds `bytes` to a usage row and returns the row's new total. */
function add(
	env: Env,
	key: string,
	day: string,
	bytes: number,
): D1PreparedStatement {
	return env.DB.prepare(
		`INSERT INTO usage (key, day, count, bytes) VALUES (?1, ?2, 0, ?3)
		ON CONFLICT (key, day) DO UPDATE SET bytes = bytes + excluded.bytes
		RETURNING bytes`,
	).bind(key, day, bytes);
}

/**
 * Wisp egress for machines in the browser: signed-in users only (Wisp v2 password: any user name, the access token as the password), to public hosts on ports 22, 80 and 443, within a daily byte quota.
 */
export default {
	fetch(request, env, ctx): Response {
		let dev = env.LOCAL_DEV === "1";
		let origin = request.headers.get("origin");
		if (
			origin &&
			origin !== env.WEB_ORIGIN &&
			!(dev && LOCAL_ORIGIN.test(origin))
		)
			return new Response("Forbidden origin", { status: 403 });

		let day = limits.today();
		let owner: string | undefined;
		let allowed = 0;
		let used = 0;
		let pending = 0;

		let save = () => {
			if (!owner || pending === 0) return;
			let n = pending;
			pending = 0;
			used += n;
			let key = owner;
			ctx.waitUntil(
				env.DB.batch([add(env, key, day, n), add(env, "egress", day, n)])
					.then(([mine, all]) => {
						let total = mine?.results[0];
						if (total && typeof total === "object" && "bytes" in total)
							used = Math.max(used, Number(total.bytes));
						let global = all?.results[0];
						if (global && typeof global === "object" && "bytes" in global)
							if (Number(global.bytes) >= limits.EGRESS_BUDGET) allowed = used;
					})
					.catch((err) => console.error("egress: saving usage failed", err)),
			);
		};

		return workers.handle(request, {
			motd: `cryosleep egress: ports ${[...PORTS].join(", ")}, ${limits.LIMITS.free.egressPerDay / 1024 ** 3} GB a day`,
			streams: 32,
			local: dev,
			auth: {
				async password(_user, token) {
					try {
						var claims = await auth.verify(env, token, "access");
					} catch {
						return false;
					}
					if (claims.plan !== "free") return false;
					owner = `egress:gh:${claims.sub}`;
					let rows = await env.DB.prepare(
						"SELECT key, bytes FROM usage WHERE day = ?1 AND key IN (?2, 'egress')",
					)
						.bind(day, owner)
						.all<{ key: string; bytes: number }>();
					used = rows.results.find((r) => r.key === owner)?.bytes ?? 0;
					let all = rows.results.find((r) => r.key === "egress")?.bytes ?? 0;
					allowed =
						all < limits.EGRESS_BUDGET ? limits.LIMITS.free.egressPerDay : 0;
					return true;
				},
			},
			allow: (t) =>
				dev || (t.type === "tcp" && PORTS.has(t.port) && !isLocal(t.host)),
			meter(bytes) {
				if (used + pending + bytes > allowed) return false;
				pending += bytes;
				if (pending >= FLUSH) save();
				return true;
			},
			end: save,
		});
	},
} satisfies ExportedHandler<Env>;
