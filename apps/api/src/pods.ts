import * as auth from "./auth";
import * as http from "./http";
import {
	ANON_BUDGET,
	CI_BUDGET,
	check,
	exceeded,
	FREE,
	LIMITS,
	OWNER_BUDGET,
	resets,
	take,
} from "./limits";

import type { Principal } from "./auth";
import type { Env } from "./env";
import type { Quota } from "./limits";

export const PART_SIZE = 8 * 1024 * 1024;
const UPLOAD_TTL = 2 * 3600;
const ID = /^[A-Za-z0-9_-]{22}$/;

type Row = {
	id: string;
	owner: string;
	plan: string;
	status: "uploading" | "ready";
	size: number;
	part_size: number;
	upload_id: string;
	public: string;
	repo: string | null;
	pr: number | null;
	created: number;
	expires: number;
};

function newId(): string {
	let bytes = crypto.getRandomValues(new Uint8Array(16));
	return btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

function objectKey(row: Pick<Row, "plan" | "id">): string {
	return `${row.plan}/${row.id}`;
}

function parts(row: Pick<Row, "size" | "part_size">): number {
	return Math.max(1, Math.ceil(row.size / row.part_size));
}

type PublicInfo = {
	format: 1;
	kernel: string;
	distro: string | undefined;
	memory: number;
	cpus: number;
};

function whole(value: unknown, min: number, max: number): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= min &&
		value <= max
	);
}

/**
 * The public description rebuilt from validated fields only, so nothing else a
 * client sends is stored or served.
 */
function toPublic(value: unknown): PublicInfo | undefined {
	if (typeof value !== "object" || value === null) return;
	let v = value as Record<string, unknown>;
	if (
		v.format !== 1 ||
		typeof v.kernel !== "string" ||
		!/^[0-9a-f]{16}$/.test(v.kernel)
	)
		return;
	if (
		v.distro !== undefined &&
		(typeof v.distro !== "string" || !/^[a-z0-9]{1,20}$/.test(v.distro))
	)
		return;
	if (!whole(v.memory, 16, 65536) || !whole(v.cpus, 1, 64)) return;
	return {
		format: 1,
		kernel: v.kernel,
		distro: v.distro,
		memory: v.memory,
		cpus: v.cpus,
	};
}

function isParts(
	value: unknown,
	count: number,
): value is { n: number; etag: string }[] {
	return (
		Array.isArray(value) &&
		value.length === count &&
		value.every(
			(p, i) =>
				typeof p === "object" &&
				p !== null &&
				p.n === i + 1 &&
				typeof p.etag === "string",
		)
	);
}

function quotas(who: Principal): Quota[] {
	let limits = LIMITS[who.plan];
	let own = { count: limits.podsPerDay, bytes: limits.bytesPerDay };
	if (who.kind === "ci")
		return [
			{ key: "ci", ...CI_BUDGET },
			{ key: `owner:${who.ownerId}`, ...OWNER_BUDGET },
			{ key: who.owner, ...own },
		];
	if (who.kind !== "anon") return [{ key: who.owner, ...own }];
	if (!who.checked)
		return [
			{ key: "anon", ...ANON_BUDGET },
			{ key: `free:ip:${who.ip}`, count: FREE.pods, bytes: limits.bytesPerDay },
		];
	let list = [
		{ key: "anon", ...ANON_BUDGET },
		{ key: `ip:${who.ip}`, ...own },
	];
	if (who.ja4) list.push({ key: `ja4:${who.ja4}`, ...own });
	return list;
}

async function find(env: Env, id: string): Promise<Row> {
	if (!ID.test(id)) http.fail(404, "No such pod");
	let row = await env.DB.prepare("SELECT * FROM pods WHERE id = ?1")
		.bind(id)
		.first<Row>();
	if (!row || row.expires < Date.now()) http.fail(404, "No such pod");
	return row;
}

async function uploading(request: Request, env: Env, id: string): Promise<Row> {
	let token = /^Bearer (.+)$/.exec(
		request.headers.get("authorization") ?? "",
	)?.[1];
	if (!token) http.fail(401, "An upload token is required");
	let claims = await auth.verify(env, token, "upload");
	if (claims.sub !== id) http.fail(403, "This upload token is for another pod");
	let row = await find(env, id);
	if (row.status !== "uploading")
		http.fail(409, "This pod is already complete");
	return row;
}

function info(row: Row) {
	return {
		id: row.id,
		size: row.size,
		created: new Date(row.created).toISOString(),
		expires: new Date(row.expires).toISOString(),
		public: JSON.parse(row.public),
	};
}

/**
 * POST /api/pods { size, public }: starts an upload after the auth and quota
 * checks.
 */
export async function create(request: Request, env: Env): Promise<Response> {
	let who =
		(await auth.principal(request, env)) ??
		(await auth.anonymous(request, env));
	let body = await http.body(request);
	let limits = LIMITS[who.plan];
	let size = body.size;
	if (typeof size !== "number" || !Number.isInteger(size) || size < 1)
		http.fail(400, "size must be a positive whole number of bytes");
	if (size > limits.podBytes)
		http.fail(
			413,
			who.plan === "anon"
				? `This machine is ${Math.ceil(size / 1024 ** 2)} MB; links made without signing in hold up to ${limits.podBytes / 1024 ** 2} MB. Sign in for ${LIMITS.free.podBytes / 1024 ** 2} MB.`
				: `This machine is ${Math.ceil(size / 1024 ** 2)} MB; links hold up to ${limits.podBytes / 1024 ** 2} MB.`,
			{ code: "size", limit: limits.podBytes, signIn: who.plan === "anon" },
		);
	let description = toPublic(body.public);
	if (!description)
		http.fail(400, "public must be the pod's public description");
	let full = await take(env.DB, quotas(who), size);
	if (full === "anon")
		http.fail(
			429,
			"Uploads without signing in are paused for today. Sign in to share.",
			{ code: "limit", what: "uploads", resets: resets(), signIn: true },
		);
	if (full && who.kind === "anon" && !who.checked) check("uploads");
	if (full) exceeded("uploads", limits.podsPerDay, who.plan);

	let now = Date.now();
	let row: Row = {
		id: newId(),
		owner: who.owner,
		plan: who.plan,
		status: "uploading",
		size,
		part_size: PART_SIZE,
		upload_id: "",
		public: JSON.stringify(description),
		repo: who.kind === "ci" ? who.repo : null,
		pr: who.kind === "ci" ? (who.pr ?? null) : null,
		created: now,
		expires: now + limits.ttl,
	};
	let upload = await env.PODS.createMultipartUpload(objectKey(row), {
		customMetadata: { owner: row.owner, expires: String(row.expires) },
	});
	row.upload_id = upload.uploadId;
	await env.DB.prepare(
		`INSERT INTO pods (id, owner, plan, status, size, part_size, upload_id, public, repo, pr, created, expires)
		VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
	)
		.bind(
			row.id,
			row.owner,
			row.plan,
			row.status,
			row.size,
			row.part_size,
			row.upload_id,
			row.public,
			row.repo,
			row.pr,
			row.created,
			row.expires,
		)
		.run();
	let token = await auth.sign(env, "upload", row.id, UPLOAD_TTL);
	return http.json(
		{
			id: row.id,
			partSize: row.part_size,
			parts: parts(row),
			upload: token,
			expires: new Date(row.expires).toISOString(),
		},
		201,
	);
}

/** PUT /api/pods/:id/parts/:n: one part of the upload. */
export async function part(
	request: Request,
	env: Env,
	id: string,
	n: number,
): Promise<Response> {
	let row = await uploading(request, env, id);
	let count = parts(row);
	if (!Number.isInteger(n) || n < 1 || n > count)
		http.fail(400, `part must be 1 to ${count}`);
	let expected =
		n < count ? row.part_size : row.size - (count - 1) * row.part_size;
	let length = Number(request.headers.get("content-length"));
	if (length !== expected)
		http.fail(400, `part ${n} must be exactly ${expected} bytes`);
	if (!request.body) http.fail(400, "The part has no body");
	let upload = env.PODS.resumeMultipartUpload(objectKey(row), row.upload_id);
	let done = await upload.uploadPart(n, request.body);
	return http.json({ n, etag: done.etag });
}

/** POST /api/pods/:id/complete { parts }: finishes the upload. */
export async function complete(
	request: Request,
	env: Env,
	id: string,
): Promise<Response> {
	let row = await uploading(request, env, id);
	let body = await http.body(request);
	let list = body.parts;
	let count = parts(row);
	if (!isParts(list, count))
		http.fail(
			400,
			`parts must list all ${count} parts in order, as { n, etag }`,
		);
	let upload = env.PODS.resumeMultipartUpload(objectKey(row), row.upload_id);
	let object = await upload.complete(
		list.map((p) => ({
			partNumber: p.n,
			etag: p.etag,
		})),
	);
	if (object.size !== row.size) {
		await env.PODS.delete(objectKey(row));
		await env.DB.prepare("DELETE FROM pods WHERE id = ?1").bind(id).run();
		http.fail(400, `The upload has ${object.size} bytes, not ${row.size}`);
	}
	await env.DB.prepare("UPDATE pods SET status = 'ready' WHERE id = ?1")
		.bind(id)
		.run();
	return http.json(info({ ...row, status: "ready" }));
}

/** DELETE /api/pods/:id/upload: abandons an unfinished upload. */
export async function abort(
	request: Request,
	env: Env,
	id: string,
): Promise<Response> {
	let row = await uploading(request, env, id);
	await env.PODS.resumeMultipartUpload(objectKey(row), row.upload_id).abort();
	await env.DB.prepare("DELETE FROM pods WHERE id = ?1").bind(id).run();
	return new Response(null, { status: 204 });
}

/** GET /api/pods/:id: what a server may know about a finished pod. */
export async function show(env: Env, id: string): Promise<Response> {
	let row = await find(env, id);
	if (row.status !== "ready") http.fail(404, "No such pod");
	return http.json(info(row));
}

/** GET /api/pods/:id/data: the encrypted pod, with Range support. */
export async function data(
	request: Request,
	env: Env,
	id: string,
): Promise<Response> {
	let row = await find(env, id);
	if (row.status !== "ready") http.fail(404, "No such pod");
	let object = await env.PODS.get(objectKey(row), {
		range: request.headers,
		onlyIf: request.headers,
	});
	if (!object) http.fail(404, "No such pod");
	let headers = new Headers({
		"content-type": "application/octet-stream",
		"accept-ranges": "bytes",
		etag: object.httpEtag,
		"cache-control": `private, max-age=${Math.max(0, Math.floor((row.expires - Date.now()) / 1000))}, immutable`,
	});
	if (!("body" in object))
		return new Response(null, {
			status: request.headers.has("if-match") ? 412 : 304,
			headers,
		});
	let range = object.range;
	if (range && "offset" in range && request.headers.has("range")) {
		let start = range.offset ?? 0;
		let length = range.length ?? object.size - start;
		headers.set(
			"content-range",
			`bytes ${start}-${start + length - 1}/${object.size}`,
		);
		headers.set("content-length", String(length));
		return new Response(object.body, { status: 206, headers });
	}
	headers.set("content-length", String(object.size));
	return new Response(object.body, { headers });
}

async function remove(env: Env, rows: Row[]): Promise<number> {
	let removed = 0;
	for (let row of rows) {
		try {
			if (row.status === "uploading")
				await env.PODS.resumeMultipartUpload(objectKey(row), row.upload_id)
					.abort()
					.catch(() => {});
			else await env.PODS.delete(objectKey(row));
			await env.DB.prepare("DELETE FROM pods WHERE id = ?1").bind(row.id).run();
			removed++;
		} catch (err) {
			console.error("could not remove pod", row.id, err);
		}
	}
	return removed;
}

/** DELETE /api/pods/:id: the owner deletes a pod. */
export async function destroy(
	request: Request,
	env: Env,
	id: string,
): Promise<Response> {
	let who = await auth.principal(request, env);
	if (!who) http.fail(401, "Sign in first");
	let row = await find(env, id);
	if (row.owner !== who.owner)
		http.fail(403, "Only the owner can delete this pod");
	await remove(env, [row]);
	return new Response(null, { status: 204 });
}

/** GET /api/pods: the caller's pods. */
export async function list(request: Request, env: Env): Promise<Response> {
	let who = await auth.principal(request, env);
	if (!who) http.fail(401, "Sign in first");
	let { results } = await env.DB.prepare(
		"SELECT * FROM pods WHERE owner = ?1 AND status = 'ready' AND expires > ?2 ORDER BY created DESC LIMIT 200",
	)
		.bind(who.owner, Date.now())
		.all<Row>();
	return http.json({ pods: results.map(info) });
}

/** DELETE /api/pods?repo=&pr=: preflight removes a closed PR's pods. */
export async function clean(request: Request, env: Env): Promise<Response> {
	let who = await auth.principal(request, env);
	if (who?.kind !== "ci")
		http.fail(401, "A GitHub Actions OIDC token is required");
	let params = new URL(request.url).searchParams;
	let repo = params.get("repo");
	let pr = Number(params.get("pr"));
	if (repo !== who.repo || !Number.isInteger(pr) || pr < 1)
		http.fail(403, "Only this repository's own pull requests");
	let { results } = await env.DB.prepare(
		"SELECT * FROM pods WHERE owner = ?1 AND repo = ?2 AND pr = ?3",
	)
		.bind(who.owner, repo, pr)
		.all<Row>();
	await remove(env, results);
	return http.json({ deleted: results.length });
}

/** The hourly sweep: deletes expired pods and stale uploads. */
export async function sweep(env: Env, now = Date.now()): Promise<number> {
	let { results } = await env.DB.prepare(
		"SELECT * FROM pods WHERE expires < ?1 OR (status = 'uploading' AND created < ?2) LIMIT 200",
	)
		.bind(now, now - UPLOAD_TTL * 1000)
		.all<Row>();
	return remove(env, results);
}
