import * as auth from "./auth";
import * as http from "./http";
import { LIMITS, take } from "./limits";

import type { Env } from "./env";

const ID = /^[0-9a-f]{64}$/;

/** POST /api/rooms { id }: opens a room. The id is sha256 of the secret in the link, which the server never sees. */
export async function create(request: Request, env: Env): Promise<Response> {
	let who =
		(await auth.principal(request, env)) ??
		(await auth.anonymous(request, env));
	if (who.kind === "ci") http.fail(403, "CI cannot open rooms");
	let body = await http.body(request);
	if (typeof body.id !== "string" || !ID.test(body.id))
		http.fail(400, "id must be the hex SHA-256 of the room secret");
	let limits = LIMITS[who.plan];
	let key = who.kind === "anon" ? `rooms:ip:${who.ip}` : `rooms:${who.owner}`;
	let full = await take(
		env.DB,
		[{ key, count: limits.roomsPerDay, bytes: Number.MAX_SAFE_INTEGER }],
		0,
	);
	if (full) http.fail(429, "Daily room limit reached");
	await env.ROOMS.getByName(body.id).open(body.id);
	return http.json(
		{
			id: body.id,
			ws: `${env.API_ORIGIN.replace(/^http/, "ws")}/api/rooms/${body.id}/ws`,
		},
		201,
	);
}

/** GET /api/rooms/:id/ws: the room's WebSocket. */
export async function socket(
	request: Request,
	env: Env,
	id: string,
): Promise<Response> {
	if (!ID.test(id)) http.fail(404, "No such room");
	return env.ROOMS.getByName(id).fetch(request);
}
