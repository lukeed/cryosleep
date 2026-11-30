import { createRemoteJWKSet, decodeJwt, jwtVerify, SignJWT } from "jose";

import * as http from "./http";

import type { Env } from "./env";
import type { Plan } from "./limits";

const GITHUB_OIDC = "https://token.actions.githubusercontent.com";
const jwks = createRemoteJWKSet(new URL(`${GITHUB_OIDC}/.well-known/jwks`));

export const ACCESS_TTL = 15 * 60;
export const REFRESH_TTL = 30 * 86_400;
/** A sign-in lasts at most this long, however often it is refreshed. */
export const SESSION_TTL = 90 * 86_400;
/**
 * A refresh token reused this soon after rotation is a second tab racing, not
 * theft.
 */
export const REUSE_GRACE = 30_000;

/** Who is calling. */
export type Principal =
	| { kind: "user"; id: number; login: string; plan: Plan; owner: string }
	| {
			kind: "ci";
			repo: string;
			repoId: string;
			ownerId: string;
			pr: number | undefined;
			plan: "ci";
			owner: string;
	  }
	| {
			kind: "anon";
			ip: string;
			ja4: string | undefined;
			plan: "anon";
			owner: string;
			/** Whether the caller passed the human check (Turnstile). */
			checked: boolean;
	  };

/** What signing and checking tokens needs, so other workers can share it. */
export type Keys = Pick<Env, "TOKEN_SECRET" | "API_ORIGIN">;

function key(env: Keys): Uint8Array {
	return new TextEncoder().encode(env.TOKEN_SECRET);
}

/**
 * A signed token of type `typ` for `sub`, valid for `seconds`.
 *
 * @example
 * 	await auth.sign(env, "upload", podId, 7200, { owner });
 */
export function sign(
	env: Keys,
	typ: string,
	sub: string,
	seconds: number,
	claims: Record<string, unknown> = {},
): Promise<string> {
	return new SignJWT({ ...claims, typ })
		.setProtectedHeader({ alg: "HS256" })
		.setIssuer(env.API_ORIGIN)
		.setAudience(env.API_ORIGIN)
		.setSubject(sub)
		.setIssuedAt()
		.setExpirationTime(`${seconds}s`)
		.sign(key(env));
}

/**
 * The claims of a token this API signed with type `typ`, or a 401.
 *
 * @example
 * 	let claims = await auth.verify(env, token, "upload");
 */
export async function verify(
	env: Keys,
	token: string,
	typ: string,
): Promise<Record<string, unknown> & { sub: string }> {
	try {
		var { payload } = await jwtVerify(token, key(env), {
			issuer: env.API_ORIGIN,
			audience: env.API_ORIGIN,
			algorithms: ["HS256"],
		});
	} catch {
		http.fail(401, "Invalid or expired token");
	}
	if (payload.typ !== typ || typeof payload.sub !== "string")
		http.fail(401, `Expected a ${typ} token`);
	return { ...payload, sub: payload.sub };
}

function bearer(request: Request): string | undefined {
	let header = request.headers.get("authorization") ?? "";
	return /^Bearer ([\w.-]+)$/.exec(header)?.[1];
}

async function oidc(env: Env, token: string): Promise<Principal> {
	try {
		var { payload } = await jwtVerify(token, jwks, {
			issuer: GITHUB_OIDC,
			audience: env.API_ORIGIN,
			algorithms: ["RS256"],
		});
	} catch {
		http.fail(401, "Invalid GitHub OIDC token");
	}
	let repo = payload.repository;
	let repoId = payload.repository_id;
	let ownerId = payload.repository_owner_id;
	if (
		typeof repo !== "string" ||
		typeof repoId !== "string" ||
		typeof ownerId !== "string"
	)
		http.fail(401, "The OIDC token has no repository");
	let pr = /^refs\/pull\/(\d+)\//.exec(String(payload.ref ?? ""))?.[1];
	return {
		kind: "ci",
		repo,
		repoId,
		ownerId,
		pr: pr ? Number(pr) : undefined,
		plan: "ci",
		owner: `repo:${repoId}`,
	};
}

/**
 * The caller from its bearer token: a user access token, or a GitHub Actions
 * OIDC token. `undefined` without a token.
 *
 * @example
 * 	let who = await auth.principal(request, env);
 */
export async function principal(
	request: Request,
	env: Env,
): Promise<Principal | undefined> {
	let token = bearer(request);
	if (!token) return;
	try {
		var issuer = decodeJwt(token).iss;
	} catch {
		http.fail(401, "Malformed token");
	}
	if (issuer === GITHUB_OIDC) return oidc(env, token);
	let claims = await verify(env, token, "access");
	if (claims.plan !== "free") http.fail(401, "Unknown plan");
	return {
		kind: "user",
		id: Number(claims.sub),
		login: String(claims.login),
		plan: claims.plan,
		owner: `gh:${claims.sub}`,
	};
}

/**
 * An anonymous caller: `checked` when it sent a Turnstile response, which must
 * pass. Without one, it may use only the free allowance.
 *
 * @example
 * 	let who = await auth.anonymous(request, env);
 */
export async function anonymous(
	request: Request,
	env: Env,
): Promise<Principal> {
	let token = request.headers.get("cf-turnstile-response");
	let ip = network(request.headers.get("cf-connecting-ip") ?? "unknown");
	let cf = (request as Request & { cf?: { botManagement?: { ja4?: string } } })
		.cf;
	let visitor = {
		kind: "anon",
		ip,
		ja4: cf?.botManagement?.ja4,
		plan: "anon",
		owner: `ip:${ip}`,
	} as const;
	if (!token) return { ...visitor, checked: false };
	let form = new FormData();
	form.set("secret", env.TURNSTILE_SECRET);
	form.set("response", token);
	form.set("remoteip", ip);
	let res = await fetch(
		"https://challenges.cloudflare.com/turnstile/v0/siteverify",
		{ method: "POST", body: form },
	);
	let result: unknown = await res.json().catch(() => undefined);
	let ok =
		typeof result === "object" &&
		result !== null &&
		"success" in result &&
		result.success === true;
	if (!ok)
		http.fail(401, "The human check failed. Try it again.", { code: "check" });
	return { ...visitor, checked: true };
}

/**
 * The quota key for an address: IPv4 as is, IPv6 by its /64, since one host
 * gets a whole /64 to rotate through.
 *
 * @example
 * 	auth.network("2001:db8:1:2:3:4:5:6"); // "2001:db8:1:2::/64"
 */
export function network(ip: string): string {
	if (!ip.includes(":")) return ip;
	let [head = "", tail = ""] = ip.toLowerCase().split("::");
	let left = head ? head.split(":") : [];
	let right = tail ? tail.split(":") : [];
	let groups = ip.includes("::")
		? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right]
		: left;
	return `${groups
		.slice(0, 4)
		.map((g) => g.replace(/^0+(?=.)/, ""))
		.join(":")}::/64`;
}

/**
 * A random token and its SHA-256, for refresh tokens kept only as hashes.
 *
 * @example
 * 	let { token, hash } = await auth.secret();
 */
export async function secret(): Promise<{ token: string; hash: string }> {
	let bytes = crypto.getRandomValues(new Uint8Array(32));
	let token = btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
	return { token, hash: await sha256(token) };
}

/**
 * Hex SHA-256 of `text`.
 *
 * @example
 * 	await auth.sha256("abc");
 */
export async function sha256(text: string): Promise<string> {
	let digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(text),
	);
	return [...new Uint8Array(digest)]
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}
