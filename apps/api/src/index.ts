import * as http from "./http";
import * as pods from "./pods";
import * as rooms from "./rooms";
import * as sessions from "./sessions";

import type { Env } from "./env";

export { Room } from "./room";

type Handler = (
	request: Request,
	env: Env,
	params: string[],
) => Promise<Response>;

const ROUTES: [string, RegExp, Handler, boolean?][] = [
	[
		"GET",
		/^\/auth\/config$/,
		async (_, e) => http.json({ github_client_id: e.GITHUB_CLIENT_ID || null }),
	],
	["GET", /^\/auth\/github$/, (r, e) => sessions.start(r, e)],
	["GET", /^\/auth\/github\/callback$/, (r, e) => sessions.callback(r, e)],
	["POST", /^\/auth\/token$/, (r, e) => sessions.token(r, e)],
	["POST", /^\/auth\/refresh$/, (r, e) => sessions.refresh(r, e), true],
	["POST", /^\/auth\/logout$/, (r, e) => sessions.logout(r, e), true],
	["GET", /^\/api\/me$/, (r, e) => sessions.me(r, e)],
	["POST", /^\/api\/pods$/, (r, e) => pods.create(r, e)],
	["GET", /^\/api\/pods$/, (r, e) => pods.list(r, e)],
	["DELETE", /^\/api\/pods$/, (r, e) => pods.clean(r, e)],
	[
		"PUT",
		/^\/api\/pods\/([^/]+)\/parts\/(\d+)$/,
		(r, e, [id, n]) => pods.part(r, e, id!, Number(n)),
	],
	[
		"POST",
		/^\/api\/pods\/([^/]+)\/complete$/,
		(r, e, [id]) => pods.complete(r, e, id!),
	],
	[
		"DELETE",
		/^\/api\/pods\/([^/]+)\/upload$/,
		(r, e, [id]) => pods.abort(r, e, id!),
	],
	["GET", /^\/api\/pods\/([^/]+)\/data$/, (r, e, [id]) => pods.data(r, e, id!)],
	["GET", /^\/api\/pods\/([^/]+)$/, (_, e, [id]) => pods.show(e, id!)],
	["DELETE", /^\/api\/pods\/([^/]+)$/, (r, e, [id]) => pods.destroy(r, e, id!)],
	["POST", /^\/api\/rooms$/, (r, e) => rooms.create(r, e)],
	[
		"GET",
		/^\/api\/rooms\/([^/]+)\/ws$/,
		(r, e, [id]) => rooms.socket(r, e, id!),
	],
];

async function route(
	request: Request,
	env: Env,
): Promise<{ response: Response; credentials: boolean }> {
	let { pathname } = new URL(request.url);
	let method = request.method === "HEAD" ? "GET" : request.method;
	let matched = ROUTES.filter(([, pattern]) => pattern.test(pathname));
	if (!matched.length)
		return {
			response: http.json({ error: "Not found" }, 404),
			credentials: false,
		};
	let credentials = matched.some(([, , , c]) => c === true);
	if (request.method === "OPTIONS")
		return { response: new Response(null, { status: 204 }), credentials };
	let hit = matched.find(([m]) => m === method);
	if (!hit)
		return {
			response: http.json({ error: "Method not allowed" }, 405),
			credentials,
		};
	let params = hit[1].exec(pathname)!.slice(1);
	try {
		return { response: await hit[2](request, env, params), credentials };
	} catch (err) {
		if (err instanceof http.HttpError)
			return {
				response: http.json({ error: err.message, ...err.extra }, err.status),
				credentials,
			};
		console.error(err);
		return {
			response: http.json({ error: "Internal error" }, 500),
			credentials,
		};
	}
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		let { response, credentials } = await route(request, env);
		if (response.status === 101) return response;
		return http.cors(request, env, response, { credentials });
	},
	async scheduled(_: ScheduledController, env: Env): Promise<void> {
		let week = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
		let jobs: [string, () => Promise<unknown>][] = [
			["pods", () => pods.sweep(env)],
			[
				"refresh tokens",
				() =>
					env.DB.prepare("DELETE FROM refresh_tokens WHERE expires < ?1")
						.bind(Date.now())
						.run(),
			],
			[
				"usage",
				() =>
					env.DB.prepare("DELETE FROM usage WHERE day < ?1").bind(week).run(),
			],
		];
		for (let [name, job] of jobs) {
			try {
				await job();
			} catch (err) {
				console.error(`sweep of ${name} failed`, err);
			}
		}
	},
} satisfies ExportedHandler<Env>;
