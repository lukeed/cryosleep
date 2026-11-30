import * as auth from "./auth";
import * as http from "./http";
import { LIMITS } from "./limits";

import type { Env } from "./env";

const COOKIE = "cryosleep_refresh";
const STATE = "cryosleep_oauth";

type GitHubUser = { id: number; login: string };

function cookie(
	name: string,
	value: string,
	path: string,
	maxAge: number,
	site: "Strict" | "Lax" = "Strict",
): string {
	return `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=${site}`;
}

function read(request: Request, name: string): string | undefined {
	for (let part of (request.headers.get("cookie") ?? "").split(";")) {
		let [k, ...v] = part.trim().split("=");
		if (k === name) return v.join("=");
	}
}

function base64url(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

async function githubUser(token: string): Promise<GitHubUser> {
	let res = await fetch("https://api.github.com/user", {
		headers: {
			authorization: `Bearer ${token}`,
			accept: "application/vnd.github+json",
			"user-agent": "cryosleep",
		},
	});
	if (!res.ok) http.fail(401, "GitHub did not accept the token");
	let user: unknown = await res.json();
	if (
		typeof user !== "object" ||
		user === null ||
		!("id" in user) ||
		!("login" in user)
	)
		http.fail(502, "Unexpected GitHub user");
	if (typeof user.id !== "number" || typeof user.login !== "string")
		http.fail(502, "Unexpected GitHub user");
	return { id: user.id, login: user.login };
}

type Family = { id: string; started: number };

const FAMILIES_PER_USER = 10;

/**
 * The GitHub user behind a token, only when GitHub issued that token to this
 * OAuth app.
 */
async function appUser(env: Env, token: string): Promise<GitHubUser> {
	let res = await fetch(
		`https://api.github.com/applications/${env.GITHUB_CLIENT_ID}/token`,
		{
			method: "POST",
			headers: {
				authorization: `Basic ${btoa(`${env.GITHUB_CLIENT_ID}:${env.GITHUB_CLIENT_SECRET}`)}`,
				accept: "application/vnd.github+json",
				"content-type": "application/json",
				"user-agent": "cryosleep",
			},
			body: JSON.stringify({ access_token: token }),
		},
	);
	if (!res.ok) http.fail(401, "This GitHub token was not issued to cryosleep");
	let body: unknown = await res.json();
	let user =
		typeof body === "object" && body !== null && "user" in body
			? body.user
			: undefined;
	if (
		typeof user !== "object" ||
		user === null ||
		!("id" in user) ||
		!("login" in user) ||
		typeof user.id !== "number" ||
		typeof user.login !== "string"
	)
		http.fail(502, "Unexpected GitHub answer");
	return { id: user.id, login: user.login };
}

async function issue(
	env: Env,
	user: GitHubUser,
	family?: Family,
): Promise<{ refresh: string; access: string; plan: string }> {
	let now = Date.now();
	let row = await env.DB.prepare(
		`INSERT INTO users (id, login, created) VALUES (?1, ?2, ?3)
		ON CONFLICT (id) DO UPDATE SET login = excluded.login
		RETURNING plan`,
	)
		.bind(user.id, user.login, now)
		.first<{ plan: string }>();
	let plan = row?.plan ?? "free";
	let { token, hash } = await auth.secret();
	let fam = family ?? {
		id: (await auth.secret()).hash.slice(0, 24),
		started: now,
	};
	await env.DB.prepare(
		"INSERT INTO refresh_tokens (hash, user_id, family, started, expires) VALUES (?1, ?2, ?3, ?4, ?5)",
	)
		.bind(hash, user.id, fam.id, fam.started, now + auth.REFRESH_TTL * 1000)
		.run();
	if (!family)
		await env.DB.prepare(
			`DELETE FROM refresh_tokens WHERE user_id = ?1 AND family NOT IN (
				SELECT family FROM refresh_tokens WHERE user_id = ?1 GROUP BY family ORDER BY MAX(started) DESC LIMIT ?2
			)`,
		)
			.bind(user.id, FAMILIES_PER_USER)
			.run();
	let access = await auth.sign(
		env,
		"access",
		String(user.id),
		auth.ACCESS_TTL,
		{ login: user.login, plan },
	);
	return { refresh: token, access, plan };
}

/** GET /auth/github?return=/path: starts GitHub sign-in with PKCE. */
export async function start(request: Request, env: Env): Promise<Response> {
	let back = new URL(request.url).searchParams.get("return") ?? "/";
	if (!back.startsWith("/") || back.startsWith("//"))
		http.fail(400, "return must be a path on the web app");
	let verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
	let challenge = base64url(
		new Uint8Array(
			await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
		),
	);
	let state = base64url(crypto.getRandomValues(new Uint8Array(16)));
	let signed = await auth.sign(env, "oauth", state, 600, { verifier, back });
	let url = new URL("https://github.com/login/oauth/authorize");
	url.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
	url.searchParams.set(
		"redirect_uri",
		`${env.API_ORIGIN}/auth/github/callback`,
	);
	url.searchParams.set("state", state);
	url.searchParams.set("code_challenge", challenge);
	url.searchParams.set("code_challenge_method", "S256");
	url.searchParams.set("allow_signup", "true");
	return new Response(null, {
		status: 302,
		headers: {
			location: url.toString(),
			"set-cookie": cookie(STATE, signed, "/auth/github/callback", 600, "Lax"),
		},
	});
}

/**
 * GET /auth/github/callback: finishes sign-in, sets the refresh cookie, and
 * returns to the web app.
 */
export async function callback(request: Request, env: Env): Promise<Response> {
	let params = new URL(request.url).searchParams;
	let code = params.get("code");
	let state = params.get("state");
	let saved = read(request, STATE);
	if (!code || !state || !saved) http.fail(400, "Missing OAuth code or state");
	let claims = await auth.verify(env, saved, "oauth");
	if (claims.sub !== state) http.fail(400, "OAuth state does not match");
	let res = await fetch("https://github.com/login/oauth/access_token", {
		method: "POST",
		headers: { accept: "application/json", "content-type": "application/json" },
		body: JSON.stringify({
			client_id: env.GITHUB_CLIENT_ID,
			client_secret: env.GITHUB_CLIENT_SECRET,
			code,
			code_verifier: claims.verifier,
			redirect_uri: `${env.API_ORIGIN}/auth/github/callback`,
		}),
	});
	let data: unknown = await res.json().catch(() => undefined);
	let token =
		typeof data === "object" && data !== null && "access_token" in data
			? data.access_token
			: undefined;
	if (typeof token !== "string") http.fail(401, "GitHub sign-in failed");
	let { refresh } = await issue(env, await githubUser(token));
	let headers = new Headers({
		location: `${env.WEB_ORIGIN}${String(claims.back)}`,
	});
	headers.append(
		"set-cookie",
		cookie(COOKIE, refresh, "/auth", auth.REFRESH_TTL),
	);
	headers.append(
		"set-cookie",
		cookie(STATE, "", "/auth/github/callback", 0, "Lax"),
	);
	return new Response(null, { status: 302, headers });
}

/**
 * POST /auth/token { github_token }: the CLI's sign-in, after GitHub's device
 * flow. Only tokens GitHub issued to this app count.
 */
export async function token(request: Request, env: Env): Promise<Response> {
	let body = await http.body(request);
	if (typeof body.github_token !== "string")
		http.fail(400, "github_token is required");
	let { refresh, access } = await issue(
		env,
		await appUser(env, body.github_token),
	);
	return http.json({ access, refresh, expires: auth.ACCESS_TTL });
}

/**
 * POST /auth/refresh: swaps a refresh token (the cookie, or `refresh` in the
 * body) for a new pair. A token is claimed once; a reuse after the grace window
 * means it was stolen, so its whole family is revoked.
 */
export async function refresh(request: Request, env: Env): Promise<Response> {
	let fromCookie = read(request, COOKIE);
	let given =
		fromCookie ??
		(request.headers.get("content-type")?.includes("json")
			? (await http.body(request)).refresh
			: undefined);
	if (given === undefined) return new Response(null, { status: 204 });
	if (typeof given !== "string" || !given) http.fail(401, "Not signed in");
	let now = Date.now();
	let hash = await auth.sha256(given);
	let row = await env.DB.prepare(
		`UPDATE refresh_tokens SET used = ?2 WHERE hash = ?1 AND used IS NULL
		RETURNING user_id, family, started, expires, (SELECT login FROM users WHERE id = user_id) AS login`,
	)
		.bind(hash, now)
		.first<{
			user_id: number;
			family: string;
			started: number;
			expires: number;
			login: string;
		}>();
	if (!row) {
		let old = await env.DB.prepare(
			"SELECT family, used FROM refresh_tokens WHERE hash = ?1",
		)
			.bind(hash)
			.first<{ family: string; used: number | null }>();
		if (old?.used && now - old.used < auth.REUSE_GRACE)
			http.fail(409, "This session was just refreshed in another tab");
		if (old)
			await env.DB.prepare("DELETE FROM refresh_tokens WHERE family = ?1")
				.bind(old.family)
				.run();
		http.fail(401, "Session expired; sign in again");
	}
	if (row.expires < now || now - row.started > auth.SESSION_TTL * 1000) {
		await env.DB.prepare("DELETE FROM refresh_tokens WHERE family = ?1")
			.bind(row.family)
			.run();
		http.fail(401, "Session expired; sign in again");
	}
	let next = await issue(
		env,
		{ id: row.user_id, login: row.login },
		{ id: row.family, started: row.started },
	);
	let body = {
		access: next.access,
		expires: auth.ACCESS_TTL,
		user: { login: row.login, plan: next.plan },
		...(fromCookie ? {} : { refresh: next.refresh }),
	};
	let headers: HeadersInit = fromCookie
		? { "set-cookie": cookie(COOKIE, next.refresh, "/auth", auth.REFRESH_TTL) }
		: {};
	return http.json(body, 200, headers);
}

/** POST /auth/logout: forgets the refresh token. */
export async function logout(request: Request, env: Env): Promise<Response> {
	let given = read(request, COOKIE);
	if (given)
		await env.DB.prepare("DELETE FROM refresh_tokens WHERE hash = ?1")
			.bind(await auth.sha256(given))
			.run();
	return new Response(null, {
		status: 204,
		headers: { "set-cookie": cookie(COOKIE, "", "/auth", 0) },
	});
}

/** GET /api/me: the signed-in user, their limits and today's usage. */
export async function me(request: Request, env: Env): Promise<Response> {
	let who = await auth.principal(request, env);
	if (who?.kind !== "user") http.fail(401, "Sign in first");
	let usage = await env.DB.prepare(
		"SELECT count, bytes FROM usage WHERE key = ?1 AND day = ?2",
	)
		.bind(who.owner, new Date().toISOString().slice(0, 10))
		.first<{ count: number; bytes: number }>();
	return http.json({
		login: who.login,
		plan: who.plan,
		limits: LIMITS[who.plan],
		usage: usage ?? { count: 0, bytes: 0 },
	});
}
