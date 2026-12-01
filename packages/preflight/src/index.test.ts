import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as blackbox from "@cryosleep/blackbox";
import * as intercom from "@cryosleep/intercom";
import * as shuttle from "@cryosleep/shuttle";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { fetchDistro } from "unkernel";
import meta from "unkernel/package.json" with { type: "json" };

import { API, worker } from "../../../apps/api/src/testing";
import * as github from "./github";
import { build, clean, prepare } from "./index";

import type { Server } from "bun";
import type { Worker } from "../../../apps/api/src/testing";

setDefaultTimeout(240_000);

let w: Worker;
let key: CryptoKey;
let jwks: unknown;
let site: Server<undefined>;
let web = "";

beforeAll(async () => {
	let pair = await generateKeyPair("RS256", { extractable: true });
	key = pair.privateKey;
	jwks = {
		keys: [
			{
				...(await exportJWK(pair.publicKey)),
				kid: "k",
				alg: "RS256",
				use: "sig",
			},
		],
	};
	let image = await fetchDistro("alpine");
	site = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: (req) =>
			new URL(req.url).pathname === `/distros/${meta.version}/alpine.erofs`
				? new Response(Bun.file(image))
				: new Response("not found", { status: 404 }),
	});
	web = `http://127.0.0.1:${site.port}`;
	w = await worker((request) =>
		request.url ===
		"https://token.actions.githubusercontent.com/.well-known/jwks"
			? Response.json(jwks)
			: undefined,
	);
});

afterAll(async () => {
	await w.dispose();
	void site.stop(true);
});

function oidc(): Promise<string> {
	return new SignJWT({
		repository: "lukeed/demo",
		repository_id: "77",
		repository_owner_id: "7",
		ref: "refs/pull/3/merge",
	})
		.setProtectedHeader({ alg: "RS256", kid: "k" })
		.setIssuer("https://token.actions.githubusercontent.com")
		.setAudience(API)
		.setIssuedAt()
		.setExpirationTime("5m")
		.sign(key);
}

describe("preflight", () => {
	test("freezes a built project with a shell waiting in it, and cleans up when the PR closes", async () => {
		let root = await mkdtemp(join(tmpdir(), "preflight-demo-"));
		await writeFile(join(root, "build.sh"), "echo built-$((6*7)) > out.txt\n");
		await mkdir(join(root, ".git"));
		await writeFile(
			join(root, ".git/config"),
			'[http "https://github.com/"]\n\textraheader = AUTHORIZATION: basic c2VjcmV0\n',
		);
		let shared = await prepare({
			root,
			run: "sh build.sh",
			start: "sleep 600",
			distro: "alpine",
			memory: 512,
			api: w.base,
			web,
			token: oidc,
		});

		let p = await blackbox.open(shared.url, { api: w.base });
		expect(p.manifest.sessions).toHaveLength(2);
		expect(p.manifest.distro?.name).toBe("alpine");
		expect(p.manifest.distro?.url).toBe(
			`${web}/distros/${meta.version}/alpine.erofs`,
		);
		let vm = await shuttle.resume(p);
		try {
			let host = intercom.host(vm);
			await host.adopt(p.manifest.sessions);
			let [a, b] = intercom.pair();
			host.join(a);
			let client = await intercom.client(b);
			let shell = client
				.sessions()
				.find((s) => s.id === p.manifest.sessions[1])!;
			let term = await client.open({ cols: 80, rows: 24, session: shell.id });
			let text = "";
			let reader = term.output.getReader();
			term.write(
				"cat out.txt; test -e .git && echo has-git || echo no-git; pgrep -x sleep >/dev/null && echo server-up\n",
			);
			let end = Date.now() + 20_000;
			while (
				!/built-42[\s\S]*-git[\s\S]*server-up/.test(text) &&
				Date.now() < end
			) {
				let r = await reader.read();
				if (r.done) break;
				text += new TextDecoder().decode(r.value);
			}
			expect(text).toMatch(/built-42[\s\S]*no-git[\s\S]*server-up/);
		} finally {
			vm.stop();
		}

		expect(
			await clean({
				repo: "lukeed/demo",
				pr: 3,
				api: w.base,
				token: await oidc(),
			}),
		).toBe(1);
		await expect(
			blackbox.info(shared.id, { api: w.base }),
		).rejects.toMatchObject({ status: 404 });
	});

	test("refuses to freeze a machine whose start command already exited", async () => {
		let root = await mkdtemp(join(tmpdir(), "preflight-start-"));
		await expect(
			build({
				root,
				start: "echo no-such-server; exit 7",
				distro: "alpine",
				memory: 512,
				web,
			}),
		).rejects.toThrow(/start command exited[\s\S]*no-such-server/);
	});

	test("reports a failing setup command with its output", async () => {
		let root = await mkdtemp(join(tmpdir(), "preflight-fail-"));
		await expect(
			prepare({
				root,
				run: "echo nope >&2; exit 4",
				distro: "alpine",
				memory: 512,
				api: w.base,
				web,
				token: oidc,
			}),
		).rejects.toThrow(/failed with 4:\nnope/);
	});
});

describe("github", () => {
	let server: Server<undefined>;
	let comments: { id: number; body: string }[] = [];

	beforeAll(() => {
		server = Bun.serve({
			port: 0,
			async fetch(req) {
				let url = new URL(req.url);
				if (req.method === "GET") return Response.json(comments);
				let body = ((await req.json()) as { body: string }).body;
				if (req.method === "POST")
					comments.push({ id: comments.length + 1, body });
				if (req.method === "PATCH")
					comments.find((c) => url.pathname.endsWith(`/${c.id}`))!.body = body;
				return Response.json({});
			},
		});
	});

	afterAll(() => server.stop(true));

	test("writes one comment and edits it on later runs", async () => {
		let ctx = {
			api: `http://localhost:${server.port}`,
			repo: "lukeed/demo",
			pr: 3,
			action: "synchronize",
			token: "t",
		};
		await github.comment(ctx, "first");
		await github.comment(ctx, "second");
		expect(comments).toHaveLength(1);
		expect(comments[0]!.body).toEndWith("second");
	});
});
