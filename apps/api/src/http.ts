import type { Env } from "./env";

export class HttpError extends Error {
	constructor(
		readonly status: number,
		message: string,
		/**
		 * More for clients to act on, sent beside `error`: a `code` and its
		 * details.
		 */
		readonly extra: Record<string, unknown> = {},
	) {
		super(message);
	}
}

/**
 * A JSON response.
 *
 * @example
 * 	return http.json({ id }, 201);
 */
export function json(
	data: unknown,
	status = 200,
	headers: HeadersInit = {},
): Response {
	return Response.json(data, { status, headers });
}

/**
 * Throws a client-visible error; the router turns it into `{ error }` with this
 * status.
 *
 * @example
 * 	http.fail(404, "No such pod");
 */
export function fail(
	status: number,
	message: string,
	extra?: Record<string, unknown>,
): never {
	throw new HttpError(status, message, extra);
}

/**
 * The request body as JSON, or a 400.
 *
 * @example
 * 	let body = await http.body(request);
 */
export async function body(request: Request): Promise<Record<string, unknown>> {
	try {
		var value: unknown = await request.json();
	} catch {
		fail(400, "The body must be JSON");
	}
	if (typeof value !== "object" || value === null || Array.isArray(value))
		fail(400, "The body must be a JSON object");
	return value as Record<string, unknown>;
}

/**
 * Adds CORS headers for the web app. Only the auth routes allow credentials
 * (the refresh cookie).
 *
 * @example
 * 	return http.cors(request, env, response, { credentials: true });
 */
export function cors(
	request: Request,
	env: Env,
	response: Response,
	options: { credentials?: boolean } = {},
): Response {
	let origin = request.headers.get("origin");
	if (!origin) return response;
	let allowed =
		origin === env.WEB_ORIGIN ||
		(env.LOCAL_DEV === "1" &&
			/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin));
	if (!allowed) return response;
	let out = new Response(response.body, response);
	out.headers.set("access-control-allow-origin", origin);
	out.headers.append("vary", "origin");
	out.headers.set(
		"access-control-expose-headers",
		"etag, content-length, content-range",
	);
	if (options.credentials)
		out.headers.set("access-control-allow-credentials", "true");
	if (request.method === "OPTIONS") {
		out.headers.set(
			"access-control-allow-methods",
			"GET, POST, PUT, DELETE, OPTIONS",
		);
		out.headers.set(
			"access-control-allow-headers",
			"authorization, content-type, cf-turnstile-response, range, if-match",
		);
		out.headers.set("access-control-max-age", "86400");
	}
	return out;
}
