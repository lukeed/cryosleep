import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";

import { exportJWK, generateKeyPair, SignJWT } from "jose";

import { API, WEB, worker } from "./testing";

import type { Worker } from "./testing";

setDefaultTimeout(60_000);

const PUBLIC = {
	format: 1,
	kernel: "0123456789abcdef",
	distro: "alpine",
	memory: 512,
	cpus: 1,
};
const USERS: Record<string, { id: number; login: string }> = {
	"gh-alice": { id: 1, login: "alice" },
	"gh-bob": { id: 2, login: "bob" },
};

let w: Worker;
let oidcKey: CryptoKey;
let jwks: unknown;

beforeAll(async () => {
	let pair = await generateKeyPair("RS256", { extractable: true });
	oidcKey = pair.privateKey;
	jwks = {
		keys: [
			{
				...(await exportJWK(pair.publicKey)),
				kid: "test",
				alg: "RS256",
				use: "sig",
			},
		],
	};
	w = await worker(async (request) => {
		let url = new URL(request.url);
		if (url.hostname === "challenges.cloudflare.com") {
			let form = await request.formData();
			return Response.json({
				success:
					form.get("response") === "ok" &&
					form.get("secret") === "turnstile-secret",
			});
		}
		if (url.href === "https://api.github.com/applications/client-id/token") {
			let { access_token } = (await request.json()) as { access_token: string };
			let user = USERS[access_token];
			return user
				? Response.json({ user })
				: new Response("not ours", { status: 404 });
		}
		if (url.href === "https://api.github.com/user") {
			let user =
				USERS[
					(request.headers.get("authorization") ?? "").replace("Bearer ", "")
				];
			return user ? Response.json(user) : new Response("bad", { status: 401 });
		}
		if (
			url.href ===
			"https://token.actions.githubusercontent.com/.well-known/jwks"
		)
			return Response.json(jwks);
	});
});

afterAll(() => w.dispose());

async function signIn(github: string): Promise<string> {
	let res = await w.fetch("/auth/token", {
		method: "POST",
		body: JSON.stringify({ github_token: github }),
		headers: { "content-type": "application/json" },
	});
	expect(res.status).toBe(200);
	let body = (await res.json()) as { access: string };
	return body.access;
}

async function oidc(claims: Record<string, unknown>): Promise<string> {
	return new SignJWT({
		repository: "lukeed/demo",
		repository_id: "42",
		repository_owner_id: "1001",
		ref: "refs/pull/7/merge",
		...claims,
	})
		.setProtectedHeader({ alg: "RS256", kid: "test" })
		.setIssuer("https://token.actions.githubusercontent.com")
		.setAudience(API)
		.setIssuedAt()
		.setExpirationTime("5m")
		.sign(oidcKey);
}

type Created = { id: string; partSize: number; parts: number; upload: string };

async function create(
	size: number,
	headers: Record<string, string>,
	ip = "203.0.113.1",
): ReturnType<Worker["fetch"]> {
	return w.fetch("/api/pods", {
		method: "POST",
		body: JSON.stringify({ size, public: PUBLIC }),
		headers: {
			"content-type": "application/json",
			"cf-connecting-ip": ip,
			...headers,
		},
	});
}

async function upload(
	data: Uint8Array<ArrayBuffer>,
	headers: Record<string, string>,
	ip?: string,
): Promise<string> {
	let res = await create(data.length, headers, ip);
	expect(res.status).toBe(201);
	let made = (await res.json()) as Created;
	let parts: { n: number; etag: string }[] = [];
	for (let n = 1; n <= made.parts; n++) {
		let chunk = data.subarray((n - 1) * made.partSize, n * made.partSize);
		let put = await w.fetch(`/api/pods/${made.id}/parts/${n}`, {
			method: "PUT",
			body: chunk,
			headers: {
				authorization: `Bearer ${made.upload}`,
				"content-length": String(chunk.length),
			},
		});
		expect(put.status).toBe(200);
		parts.push((await put.json()) as { n: number; etag: string });
	}
	let done = await w.fetch(`/api/pods/${made.id}/complete`, {
		method: "POST",
		body: JSON.stringify({ parts }),
		headers: {
			authorization: `Bearer ${made.upload}`,
			"content-type": "application/json",
		},
	});
	expect(done.status).toBe(200);
	return made.id;
}

function bytes(n: number, seed = 7): Uint8Array<ArrayBuffer> {
	let out = new Uint8Array(n);
	for (let i = 0; i < n; i++) out[i] = (i * seed + (i >> 8)) & 255;
	return out;
}

describe("anonymous pods", () => {
	test("allow 5 a day without the human check, then ask for it, then explain the limit", async () => {
		let ip = { "cf-connecting-ip": "198.51.100.77" };
		for (let i = 0; i < 5; i++)
			expect((await create(100, ip)).status).toBe(201);
		let ask = await create(100, ip);
		expect(ask.status).toBe(428);
		expect(await ask.json()).toMatchObject({ code: "check" });
		let bad = await create(100, { ...ip, "cf-turnstile-response": "bad" });
		expect(bad.status).toBe(401);
		expect(await bad.json()).toMatchObject({ code: "check" });

		let checked = { ...ip, "cf-turnstile-response": "ok" };
		for (let i = 0; i < 5; i++)
			expect((await create(100, checked)).status).toBe(201);
		let over = await create(100, checked);
		expect(over.status).toBe(429);
		expect(await over.json()).toMatchObject({
			code: "limit",
			what: "uploads",
			limit: 5,
			signIn: true,
			resets: expect.stringMatching(/T00:00:00\.000Z$/),
		});
		let big = await create(30 * 1024 * 1024, checked);
		expect(big.status).toBe(413);
		expect(await big.json()).toMatchObject({ code: "size", signIn: true });
	});

	test("upload, then anyone with the id downloads, also by range", async () => {
		let data = bytes(70_000);
		let id = await upload(
			data,
			{ "cf-turnstile-response": "ok" },
			"203.0.113.50",
		);
		let meta = await w.fetch(`/api/pods/${id}`);
		expect(await meta.json()).toMatchObject({
			id,
			size: 70_000,
			public: PUBLIC,
		});

		let full = await w.fetch(`/api/pods/${id}/data`, {
			headers: { origin: WEB },
		});
		expect(full.headers.get("access-control-allow-origin")).toBe(WEB);
		expect(full.headers.get("access-control-allow-credentials")).toBeNull();
		expect(new Uint8Array(await full.arrayBuffer())).toEqual(data);

		let part = await w.fetch(`/api/pods/${id}/data`, {
			headers: { range: "bytes=100-199" },
		});
		expect(part.status).toBe(206);
		expect(part.headers.get("content-range")).toBe("bytes 100-199/70000");
		expect(new Uint8Array(await part.arrayBuffer())).toEqual(
			data.subarray(100, 200),
		);

		let etag = full.headers.get("etag")!;
		let rest = await w.fetch(`/api/pods/${id}/data`, {
			headers: { range: "bytes=69000-", "if-match": etag },
		});
		expect(rest.status).toBe(206);
		expect(new Uint8Array(await rest.arrayBuffer())).toEqual(
			data.subarray(69000),
		);
		let stale = await w.fetch(`/api/pods/${id}/data`, {
			headers: { range: "bytes=69000-", "if-match": '"other"' },
		});
		expect(stale.status).toBe(412);

		let preflight = await w.fetch(`/api/pods/${id}/data`, {
			method: "OPTIONS",
			headers: { origin: WEB },
		});
		expect(preflight.headers.get("access-control-allow-headers")).toContain(
			"if-match",
		);
	});

	test("are capped at 25 MB and 5 a day per address", async () => {
		let ip = "198.51.100.9";
		let big = await create(
			25 * 1024 * 1024 + 1,
			{ "cf-turnstile-response": "ok" },
			ip,
		);
		expect(big.status).toBe(413);
		for (let i = 0; i < 5; i++)
			await upload(bytes(10), { "cf-turnstile-response": "ok" }, ip);
		let sixth = await create(10, { "cf-turnstile-response": "ok" }, ip);
		expect(sixth.status).toBe(429);
		expect(
			(await create(10, { "cf-turnstile-response": "ok" }, "198.51.100.10"))
				.status,
		).toBe(201);
	});

	test("expire after a day", async () => {
		let id = await upload(
			bytes(10),
			{ "cf-turnstile-response": "ok" },
			"203.0.113.77",
		);
		let row = await w.db
			.prepare("SELECT created, expires FROM pods WHERE id = ?1")
			.bind(id)
			.first<{ created: number; expires: number }>();
		expect(row!.expires - row!.created).toBe(86_400_000);
	});
});

describe("signed-in pods", () => {
	test("upload in several parts, list, and only the owner deletes", async () => {
		let alice = await signIn("gh-alice");
		let bob = await signIn("gh-bob");
		let data = bytes(32 * 1024 * 1024 + 5000, 13);
		let id = await upload(data, { authorization: `Bearer ${alice}` });
		let back = await w.fetch(`/api/pods/${id}/data`);
		expect(Number(back.headers.get("content-length"))).toBe(data.length);
		expect(new Uint8Array(await back.arrayBuffer())).toEqual(data);

		let mine = (await (
			await w.fetch("/api/pods", {
				headers: { authorization: `Bearer ${alice}` },
			})
		).json()) as { pods: { id: string }[] };
		expect(mine.pods.map((p) => p.id)).toContain(id);
		expect(
			(
				await w.fetch(`/api/pods/${id}`, {
					method: "DELETE",
					headers: { authorization: `Bearer ${bob}` },
				})
			).status,
		).toBe(403);
		expect(
			(
				await w.fetch(`/api/pods/${id}`, {
					method: "DELETE",
					headers: { authorization: `Bearer ${alice}` },
				})
			).status,
		).toBe(204);
		expect((await w.fetch(`/api/pods/${id}/data`)).status).toBe(404);
	});

	test("reject parts of the wrong size and tokens for another pod", async () => {
		let alice = await signIn("gh-alice");
		let a = (await (
			await create(1000, { authorization: `Bearer ${alice}` })
		).json()) as Created;
		let b = (await (
			await create(1000, { authorization: `Bearer ${alice}` })
		).json()) as Created;
		let wrong = await w.fetch(`/api/pods/${a.id}/parts/1`, {
			method: "PUT",
			body: bytes(999),
			headers: { authorization: `Bearer ${a.upload}`, "content-length": "999" },
		});
		expect(wrong.status).toBe(400);
		let other = await w.fetch(`/api/pods/${a.id}/parts/1`, {
			method: "PUT",
			body: bytes(1000),
			headers: {
				authorization: `Bearer ${b.upload}`,
				"content-length": "1000",
			},
		});
		expect(other.status).toBe(403);
		let early = await w.fetch(`/api/pods/${a.id}`);
		expect(early.status).toBe(404);
		let aborted = await w.fetch(`/api/pods/${a.id}/upload`, {
			method: "DELETE",
			headers: { authorization: `Bearer ${a.upload}` },
		});
		expect(aborted.status).toBe(204);
	});

	test("store only the validated public fields, and are cached privately", async () => {
		let alice = await signIn("gh-alice");
		let made = (await (
			await w.fetch("/api/pods", {
				method: "POST",
				body: JSON.stringify({
					size: 10,
					public: {
						...PUBLIC,
						title: "secret project",
						junk: "x".repeat(5000),
					},
				}),
				headers: {
					authorization: `Bearer ${alice}`,
					"content-type": "application/json",
				},
			})
		).json()) as Created;
		let row = await w.db
			.prepare("SELECT public FROM pods WHERE id = ?1")
			.bind(made.id)
			.first<{ public: string }>();
		expect(JSON.parse(row!.public)).toEqual(PUBLIC);
		let id = await upload(bytes(10), { authorization: `Bearer ${alice}` });
		let res = await w.fetch(`/api/pods/${id}/data`);
		expect(res.headers.get("cache-control")).toStartWith("private,");
	});

	test("reject a malformed public description", async () => {
		let alice = await signIn("gh-alice");
		let res = await w.fetch("/api/pods", {
			method: "POST",
			body: JSON.stringify({
				size: 10,
				public: { ...PUBLIC, title: "leak", kernel: "x" },
			}),
			headers: {
				authorization: `Bearer ${alice}`,
				"content-type": "application/json",
			},
		});
		expect(res.status).toBe(400);
	});
});

describe("ci pods", () => {
	test("upload with a GitHub OIDC token and are cleaned up per pull request", async () => {
		let token = await oidc({});
		let id = await upload(bytes(500), { authorization: `Bearer ${token}` });
		let row = await w.db
			.prepare("SELECT owner, repo, pr FROM pods WHERE id = ?1")
			.bind(id)
			.first();
		expect(row).toEqual({ owner: "repo:42", repo: "lukeed/demo", pr: 7 });

		let foreign = await w.fetch(`/api/pods?repo=other/repo&pr=7`, {
			method: "DELETE",
			headers: { authorization: `Bearer ${token}` },
		});
		expect(foreign.status).toBe(403);
		let cleaned = await w.fetch(`/api/pods?repo=lukeed/demo&pr=7`, {
			method: "DELETE",
			headers: { authorization: `Bearer ${token}` },
		});
		expect(await cleaned.json()).toEqual({ deleted: 1 });
		expect((await w.fetch(`/api/pods/${id}`)).status).toBe(404);
	});

	test("refuse OIDC tokens for another audience", async () => {
		let wrong = await new SignJWT({ repository: "x/y", repository_id: "1" })
			.setProtectedHeader({ alg: "RS256", kid: "test" })
			.setIssuer("https://token.actions.githubusercontent.com")
			.setAudience("https://elsewhere.example")
			.setExpirationTime("5m")
			.sign(oidcKey);
		expect(
			(await create(10, { authorization: `Bearer ${wrong}` })).status,
		).toBe(401);
	});
});

describe("sweep", () => {
	test("removes expired pods and their objects", async () => {
		let alice = await signIn("gh-alice");
		let id = await upload(bytes(10), { authorization: `Bearer ${alice}` });
		await w.db
			.prepare("UPDATE pods SET expires = 1 WHERE id = ?1")
			.bind(id)
			.run();
		let result = await (
			await w.mf.getWorker()
		).scheduled({ cron: "17 * * * *" });
		expect(result.outcome).toBe("ok");
		let row = await w.db
			.prepare("SELECT id FROM pods WHERE id = ?1")
			.bind(id)
			.first();
		expect(row).toBeNull();
		let bucket = await w.mf.getR2Bucket("PODS");
		expect(await bucket.head(`free/${id}`)).toBeNull();
	});
});
