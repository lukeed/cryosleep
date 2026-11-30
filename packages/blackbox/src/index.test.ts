import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";

import * as pod from "@cryosleep/pod";
import { createKernel } from "unkernel";

import type { KernelInstance, KernelSnapshot } from "unkernel";

import { worker } from "../../../apps/api/src/testing";
import * as blackbox from "./index";

import type { Worker } from "../../../apps/api/src/testing";

setDefaultTimeout(60_000);

let w: Worker;
let options: blackbox.Options;
const MINUTE = 60_000;

beforeAll(async () => {
	w = await worker(async (request) => {
		let url = new URL(request.url);
		if (url.hostname === "challenges.cloudflare.com")
			return Response.json({ success: true });
		if (url.href === "https://api.github.com/applications/client-id/token")
			return Response.json({ user: { id: 5, login: "dev" } });
	});
	options = {
		api: w.base,
		web: "https://cryosleep.dev",
		turnstile: "ok",
	};
});

afterAll(() => w.dispose());

/** A stopped machine's snapshot, retried while the last command's packets are still in flight. */
async function freeze(vm: KernelInstance): Promise<KernelSnapshot> {
	for (let attempt = 0; ; attempt++) {
		try {
			return await vm.snapshot({ stop: true, dropCaches: true });
		} catch (err) {
			if (attempt >= 40 || !/in flight/.test(String(err))) throw err;
			await Bun.sleep(50);
		}
	}
}

describe("blackbox", () => {
	test(
		"shares a running machine as a link that opens and resumes elsewhere",
		async () => {
			let vm = await createKernel({ memoryMiB: 256 });
			await vm.exec("sh", ["-c", "echo 'bug: off by one' > /root/repro.txt"]);
			let snapshot = await freeze(vm);

			let seen: number[] = [];
			let shared = await blackbox.share(
				pod.create(snapshot, { title: "repro" }),
				{ ...options, progress: (sent) => seen.push(sent) },
			);
			expect(shared.url).toBe(
				`https://cryosleep.dev/b/${shared.id}#${shared.key}`,
			);
			expect(seen.at(-1)).toBe(shared.size);
			expect(blackbox.parse(shared.url)).toEqual({
				id: shared.id,
				key: shared.key,
			});

			let info = await blackbox.info(shared.id, options);
			expect(info).toMatchObject({
				id: shared.id,
				size: shared.size,
				public: { format: 1, memory: 256, cpus: 1 },
			});
			expect(JSON.stringify(info)).not.toContain("repro");

			let opened = await blackbox.open(shared.url, options);
			expect(opened.manifest.title).toBe("repro");
			let again = await createKernel({ restore: opened.snapshot });
			let r = await again.exec("cat", ["/root/repro.txt"]);
			again.stop();
			expect(r.stdout.trim()).toBe("bug: off by one");
		},
		MINUTE,
	);

	test(
		"picks a download up where it broke off",
		async () => {
			let vm = await createKernel({ memoryMiB: 256 });
			await vm.exec("sh", ["-c", "echo resumed > /root/r.txt"]);
			let snapshot = await freeze(vm);
			let shared = await blackbox.share(pod.create(snapshot), options);
			let ranges: (string | null)[] = [];
			let broken = false;
			let flaky: typeof fetch = Object.assign(
				async (input: RequestInfo | URL, init?: RequestInit) => {
					let res = await fetch(input, init);
					if (!String(input).endsWith("/data")) return res;
					ranges.push(new Headers(init?.headers).get("range"));
					if (broken || !res.body) return res;
					broken = true;
					let reader = res.body.getReader();
					let sent = 0;
					let cut = new ReadableStream<Uint8Array>({
						async pull(controller) {
							let r = await reader.read();
							if (r.done || sent > 100_000)
								return controller.error(new Error("connection reset"));
							sent += r.value.length;
							controller.enqueue(r.value);
						},
					});
					return new Response(cut, { headers: res.headers });
				},
				{ preconnect: fetch.preconnect },
			);
			let opened = await blackbox.open(shared.url, {
				...options,
				fetch: flaky,
			});
			expect(ranges[0]).toBeNull();
			expect(ranges[1]).toMatch(/^bytes=\d+-$/);
			let again = await createKernel({ restore: opened.snapshot });
			let r = await again.exec("cat", ["/root/r.txt"]);
			again.stop();
			expect(r.stdout.trim()).toBe("resumed");
		},
		MINUTE,
	);

	test(
		"refuses links with a wrong key or another shape",
		async () => {
			let vm = await createKernel({ memoryMiB: 256 });
			await vm.exec("true");
			let snapshot = await freeze(vm);
			let shared = await blackbox.share(pod.create(snapshot), options);
			let wrong = `https://cryosleep.dev/b/${shared.id}#${await pod.key()}`;
			await expect(blackbox.open(wrong, options)).rejects.toThrow();
			await expect(
				blackbox.parse("https://cryosleep.dev/b/short#AGE-SECRET-KEY-1X"),
			).toBeUndefined();
			expect(blackbox.parse("not a url")).toBeUndefined();
			await expect(
				blackbox.open("https://example.com/x", options),
			).rejects.toThrow("Not a cryosleep link");
		},
		MINUTE,
	);

	test(
		"loads a sealed pod from any server, with its key",
		async () => {
			let vm = await createKernel({ memoryMiB: 256 });
			await vm.exec("sh", ["-c", "echo static > /root/s.txt"]);
			let snapshot = await freeze(vm);
			let sealed = await pod.seal(pod.create(snapshot, { title: "demo" }));
			let bytes = new Uint8Array(
				await new Response(sealed.stream).arrayBuffer(),
			);
			let server = Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				fetch: () => new Response(bytes),
			});
			try {
				let url = `http://127.0.0.1:${server.port}/demos/demo.pod`;
				let seen: number[] = [];
				let opened = await blackbox.load(url, sealed.key, {
					progress: (got) => seen.push(got),
				});
				expect(opened.manifest.title).toBe("demo");
				expect(seen.at(-1)).toBe(bytes.length);
				let again = await createKernel({ restore: opened.snapshot });
				let r = await again.exec("cat", ["/root/s.txt"]);
				again.stop();
				expect(r.stdout.trim()).toBe("static");
				await expect(blackbox.load(url, await pod.key())).rejects.toThrow();
			} finally {
				void server.stop(true);
			}
		},
		MINUTE,
	);

	test(
		"lets only the owner delete",
		async () => {
			let res = await w.fetch("/auth/token", {
				method: "POST",
				body: JSON.stringify({ github_token: "x" }),
				headers: { "content-type": "application/json" },
			});
			let { access } = (await res.json()) as { access: string };
			let vm = await createKernel({ memoryMiB: 256 });
			await vm.exec("true");
			let snapshot = await freeze(vm);
			let mine = await blackbox.share(pod.create(snapshot), {
				...options,
				turnstile: undefined,
				token: async () => access,
			});
			await expect(blackbox.remove(mine.id, options)).rejects.toThrow("(401)");
			await blackbox.remove(mine.id, { ...options, token: access });
			await expect(blackbox.info(mine.id, options)).rejects.toThrow("(404)");
		},
		MINUTE,
	);
});
