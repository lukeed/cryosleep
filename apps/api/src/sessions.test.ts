import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";

import { WEB, worker } from "./testing";

import type { Worker } from "./testing";

setDefaultTimeout(60_000);

let w: Worker;
let verifiers: string[] = [];

async function s256(text: string): Promise<string> {
	let digest = new Uint8Array(
		await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
	);
	return btoa(String.fromCharCode(...digest))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

let challenge = "";

beforeAll(async () => {
	w = await worker(async (request) => {
		let url = new URL(request.url);
		if (url.href === "https://github.com/login/oauth/access_token") {
			let body = (await request.json()) as Record<string, string>;
			verifiers.push(body.code_verifier!);
			let ok =
				body.code === "good-code" &&
				body.client_secret === "client-secret" &&
				(await s256(body.code_verifier!)) === challenge;
			return Response.json(
				ok ? { access_token: "gh-alice" } : { error: "bad_verification_code" },
			);
		}
		if (url.href === "https://api.github.com/applications/client-id/token") {
			let auth = request.headers.get("authorization");
			let { access_token } = (await request.json()) as { access_token: string };
			let ours =
				auth === `Basic ${btoa("client-id:client-secret")}` &&
				access_token === "gh-alice";
			return ours
				? Response.json({ user: { id: 1, login: "alice" } })
				: new Response("not ours", { status: 404 });
		}
		if (url.href === "https://api.github.com/user") {
			return request.headers.get("authorization") === "Bearer gh-alice"
				? Response.json({ id: 1, login: "alice" })
				: new Response("no", { status: 401 });
		}
	});
});

afterAll(() => w.dispose());

function cookies(res: {
	headers: { getSetCookie(): string[] };
}): Record<string, string> {
	let out: Record<string, string> = {};
	for (let line of res.headers.getSetCookie()) {
		let [pair] = line.split(";");
		let [k, ...v] = pair!.split("=");
		out[k!] = v.join("=");
	}
	return out;
}

describe("browser sign-in", () => {
	test("runs GitHub OAuth with PKCE and sets a strict refresh cookie", async () => {
		let start = await w.fetch("/auth/github?return=/b/abc", {
			redirect: "manual",
		});
		expect(start.status).toBe(302);
		let location = new URL(start.headers.get("location")!);
		expect(location.origin + location.pathname).toBe(
			"https://github.com/login/oauth/authorize",
		);
		expect(location.searchParams.get("code_challenge_method")).toBe("S256");
		challenge = location.searchParams.get("code_challenge")!;
		let state = location.searchParams.get("state")!;
		let stateCookie = start.headers.getSetCookie()[0]!;
		expect(stateCookie).toContain("SameSite=Lax");
		expect(stateCookie).toContain("HttpOnly");

		let wrong = await w.fetch(
			`/auth/github/callback?code=good-code&state=other`,
			{
				redirect: "manual",
				headers: {
					cookie: `cryosleep_oauth=${cookies(start).cryosleep_oauth}`,
				},
			},
		);
		expect(wrong.status).toBe(400);

		let back = await w.fetch(
			`/auth/github/callback?code=good-code&state=${state}`,
			{
				redirect: "manual",
				headers: {
					cookie: `cryosleep_oauth=${cookies(start).cryosleep_oauth}`,
				},
			},
		);
		expect(back.status).toBe(302);
		expect(back.headers.get("location")).toBe(`${WEB}/b/abc`);
		let refreshCookie = back.headers
			.getSetCookie()
			.find((c) => c.startsWith("cryosleep_refresh="))!;
		expect(refreshCookie).toContain("SameSite=Strict");
		expect(refreshCookie).toContain("Path=/auth");

		let refreshed = await w.fetch("/auth/refresh", {
			method: "POST",
			headers: {
				origin: WEB,
				cookie: `cryosleep_refresh=${cookies(back).cryosleep_refresh}`,
			},
		});
		expect(refreshed.status).toBe(200);
		expect(refreshed.headers.get("access-control-allow-origin")).toBe(WEB);
		expect(refreshed.headers.get("access-control-allow-credentials")).toBe(
			"true",
		);
		let body = (await refreshed.json()) as Record<string, unknown>;
		expect(body).toMatchObject({ user: { login: "alice", plan: "free" } });
		expect(body.refresh).toBeUndefined();
		expect(cookies(refreshed).cryosleep_refresh).not.toBe(
			cookies(back).cryosleep_refresh,
		);

		let me = await w.fetch("/api/me", {
			headers: { authorization: `Bearer ${body.access}` },
		});
		expect(await me.json()).toMatchObject({
			login: "alice",
			plan: "free",
			usage: { count: 0, bytes: 0 },
		});
	});

	test("refuses a return path on another site", async () => {
		expect(
			(
				await w.fetch("/auth/github?return=//evil.example", {
					redirect: "manual",
				})
			).status,
		).toBe(400);
		expect(
			(
				await w.fetch("/auth/github?return=https://evil.example", {
					redirect: "manual",
				})
			).status,
		).toBe(400);
	});
});

describe("cli sign-in", () => {
	test("swaps a GitHub token for a rotating token pair", async () => {
		let first = (await (
			await w.fetch("/auth/token", {
				method: "POST",
				body: JSON.stringify({ github_token: "gh-alice" }),
				headers: { "content-type": "application/json" },
			})
		).json()) as Record<string, string>;
		expect(first.access).toBeString();
		let next = await w.fetch("/auth/refresh", {
			method: "POST",
			body: JSON.stringify({ refresh: first.refresh }),
			headers: { "content-type": "application/json" },
		});
		expect(next.status).toBe(200);
		expect(
			((await next.json()) as Record<string, string>).refresh,
		).toBeString();
		let reused = await w.fetch("/auth/refresh", {
			method: "POST",
			body: JSON.stringify({ refresh: first.refresh }),
			headers: { "content-type": "application/json" },
		});
		expect(reused.status).toBe(409);
		let bad = await w.fetch("/auth/token", {
			method: "POST",
			body: JSON.stringify({ github_token: "gh-nobody" }),
			headers: { "content-type": "application/json" },
		});
		expect(bad.status).toBe(401);
	});

	test("revokes the whole family when an old token comes back after the grace window", async () => {
		let pair = (await (
			await w.fetch("/auth/token", {
				method: "POST",
				body: JSON.stringify({ github_token: "gh-alice" }),
				headers: { "content-type": "application/json" },
			})
		).json()) as Record<string, string>;
		let rotated = (await (
			await w.fetch("/auth/refresh", {
				method: "POST",
				body: JSON.stringify({ refresh: pair.refresh }),
				headers: { "content-type": "application/json" },
			})
		).json()) as Record<string, string>;
		await w.db
			.prepare(
				"UPDATE refresh_tokens SET used = used - 60000 WHERE used IS NOT NULL",
			)
			.run();
		let stolen = await w.fetch("/auth/refresh", {
			method: "POST",
			body: JSON.stringify({ refresh: pair.refresh }),
			headers: { "content-type": "application/json" },
		});
		expect(stolen.status).toBe(401);
		let victim = await w.fetch("/auth/refresh", {
			method: "POST",
			body: JSON.stringify({ refresh: rotated.refresh }),
			headers: { "content-type": "application/json" },
		});
		expect(victim.status).toBe(401);
	});

	test("ends a sign-in after its absolute lifetime and keeps at most 10 per user", async () => {
		let sign = async () =>
			(await (
				await w.fetch("/auth/token", {
					method: "POST",
					body: JSON.stringify({ github_token: "gh-alice" }),
					headers: { "content-type": "application/json" },
				})
			).json()) as Record<string, string>;
		let old = await sign();
		await w.db
			.prepare("UPDATE refresh_tokens SET started = started - ?1")
			.bind(91 * 86_400_000)
			.run();
		let late = await w.fetch("/auth/refresh", {
			method: "POST",
			body: JSON.stringify({ refresh: old.refresh }),
			headers: { "content-type": "application/json" },
		});
		expect(late.status).toBe(401);
		for (let i = 0; i < 12; i++) await sign();
		let row = await w.db
			.prepare(
				"SELECT COUNT(DISTINCT family) AS n FROM refresh_tokens WHERE user_id = 1",
			)
			.first<{ n: number }>();
		expect(row!.n).toBeLessThanOrEqual(10);
	});

	test("answers 204 when there is no refresh token at all", async () => {
		let res = await w.fetch("/auth/refresh", { method: "POST" });
		expect(res.status).toBe(204);
	});

	test("logout forgets the refresh token", async () => {
		let pair = (await (
			await w.fetch("/auth/token", {
				method: "POST",
				body: JSON.stringify({ github_token: "gh-alice" }),
				headers: { "content-type": "application/json" },
			})
		).json()) as Record<string, string>;
		let out = await w.fetch("/auth/logout", {
			method: "POST",
			headers: { cookie: `cryosleep_refresh=${pair.refresh}` },
		});
		expect(out.status).toBe(204);
		let after = await w.fetch("/auth/refresh", {
			method: "POST",
			headers: { cookie: `cryosleep_refresh=${pair.refresh}` },
		});
		expect(after.status).toBe(401);
	});
});

describe("config", () => {
	test("publishes the GitHub client id for the CLI's device flow", async () => {
		expect(await (await w.fetch("/auth/config")).json()).toEqual({
			github_client_id: "client-id",
		});
	});
});

describe("cors", () => {
	test("allows the web app without credentials on api routes", async () => {
		let pre = await w.fetch("/api/pods", {
			method: "OPTIONS",
			headers: { origin: WEB, "access-control-request-method": "POST" },
		});
		expect(pre.status).toBe(204);
		expect(pre.headers.get("access-control-allow-origin")).toBe(WEB);
		expect(pre.headers.get("access-control-allow-credentials")).toBeNull();
		expect(pre.headers.get("access-control-allow-headers")).toContain(
			"cf-turnstile-response",
		);
		let evil = await w.fetch("/api/pods", {
			method: "OPTIONS",
			headers: { origin: "https://evil.example" },
		});
		expect(evil.headers.get("access-control-allow-origin")).toBeNull();
	});

	test("refuses localhost origins unless LOCAL_DEV is set", async () => {
		let prod = await worker(() => undefined, { LOCAL_DEV: "0" });
		try {
			let res = await prod.fetch("/api/pods", {
				method: "OPTIONS",
				headers: { origin: "http://localhost:5173" },
			});
			expect(res.headers.get("access-control-allow-origin")).toBeNull();
		} finally {
			await prod.dispose();
		}
	});

	test("rejects bearer tokens it did not sign", async () => {
		let forged =
			"eyJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJodHRwczovL2FwaS5jcnlvc2xlZXAuZGV2IiwidHlwIjoiYWNjZXNzIiwic3ViIjoiMSIsInBsYW4iOiJmcmVlIn0.c2lnbmF0dXJl";
		expect(
			(
				await w.fetch("/api/me", {
					headers: { authorization: `Bearer ${forged}` },
				})
			).status,
		).toBe(401);
		expect((await w.fetch("/api/me")).status).toBe(401);
	});
});
