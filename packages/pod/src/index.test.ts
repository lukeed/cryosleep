import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";

import { createKernel } from "unkernel";
import { settled } from "../../../testing/vm";

import * as pod from "./index";

import type { KernelSnapshot } from "unkernel";

setDefaultTimeout(60_000);

let snapshot: KernelSnapshot;

beforeAll(async () => {
	let vm = await createKernel({ memoryMiB: 256 });
	await vm.exec("sh", ["-c", "echo frozen > /root/note"]);
	await settled(vm);
	snapshot = await vm.snapshot({ stop: true, dropCaches: true });
});

function digest(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

async function sealed(
	p: pod.Pod,
	key?: string,
): Promise<{ data: Uint8Array<ArrayBuffer>; key: string }> {
	let s = await pod.seal(p, key);
	return {
		data: new Uint8Array(await new Response(s.stream).arrayBuffer()),
		key: s.key,
	};
}

describe("key", () => {
	test("makes distinct age identities", async () => {
		let a = await pod.key();
		expect(pod.isKey(a)).toBe(true);
		expect(a).not.toBe(await pod.key());
		expect(pod.isKey("AGE-SECRET-KEY-1nope")).toBe(false);
	});
});

describe("create", () => {
	test("records the kernel, memory, cpus and sessions", () => {
		let p = pod.create(snapshot, { title: "demo", sessions: ["abc"] });
		expect(p.manifest).toMatchObject({
			format: 1,
			title: "demo",
			memory: 256,
			cpus: 1,
			sessions: ["abc"],
			distro: undefined,
		});
		expect(p.manifest.kernel.fingerprint).toBe(snapshot.fingerprint);
		expect(pod.mismatch(p.manifest)).toBeUndefined();
		expect(
			pod.mismatch({
				...p.manifest,
				kernel: { ...p.manifest.kernel, unkernel: "0.0.1" },
			}),
		).toContain("made with unkernel 0.0.1");
	});
});

describe("seal and open", () => {
	test("round-trips a pod that restores and runs", async () => {
		let original = pod.create(snapshot, { title: "round trip" });
		let { data, key } = await sealed(original);
		expect(data.length).toBeLessThan(snapshot.memory.byteLength / 4);
		let opened = await pod.open(data, key);
		expect(opened.manifest).toEqual(original.manifest);
		expect(digest(opened.snapshot.memory)).toBe(digest(snapshot.memory));

		let vm = await createKernel({ restore: opened.snapshot });
		let r = await vm.exec("cat", ["/root/note"]);
		vm.stop();
		expect(r.stdout.trim()).toBe("frozen");
	});

	test("opens from a stream and a blob", async () => {
		let { data, key } = await sealed(pod.create(snapshot));
		let fromStream = await pod.open(new Blob([data]).stream(), key);
		let fromBlob = await pod.open(new Blob([data]), key);
		expect(fromStream.manifest).toEqual(fromBlob.manifest);
	});

	test("refuses a wrong key and a damaged file", async () => {
		let { data, key } = await sealed(pod.create(snapshot));
		await expect(pod.open(data, await pod.key())).rejects.toThrow();
		let broken = data.slice();
		broken[broken.length - 100]! ^= 1;
		await expect(pod.open(broken, key)).rejects.toThrow();
		await expect(pod.open(data, "not a key")).rejects.toThrow(
			"Invalid pod key",
		);
	});

	test("never puts the manifest or memory in the clear", async () => {
		let { data } = await sealed(
			pod.create(snapshot, { title: "secret-title-123" }),
		);
		let text = new TextDecoder("latin1").decode(data);
		expect(text).not.toContain("secret-title-123");
		expect(text).not.toContain("CRYOPOD1");
	});

	test("describes only what a server may see", async () => {
		let p = pod.create(snapshot, { title: "private" });
		let info = await pod.describe(p.manifest);
		expect(info).toEqual({
			format: 1,
			kernel: expect.stringMatching(/^[0-9a-f]{16}$/),
			distro: undefined,
			memory: 256,
			cpus: 1,
		});
	});
});
