import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as blackbox from "@cryosleep/blackbox";
import * as pod from "@cryosleep/pod";
import { createKernel } from "unkernel";
import { settled } from "../../../testing/vm";

import { worker } from "../../../apps/api/src/testing";

import type { Worker } from "../../../apps/api/src/testing";

setDefaultTimeout(120_000);

const BIN = join(import.meta.dir, "bin.ts");
let w: Worker;
let config = "";

beforeAll(async () => {
	w = await worker((request) =>
		new URL(request.url).hostname === "challenges.cloudflare.com"
			? Response.json({ success: true })
			: undefined,
	);
	config = await mkdtemp(join(tmpdir(), "cryosleep-cli-"));
});

afterAll(() => w.dispose());

async function cli(
	args: string[],
): Promise<{ code: number; out: string; err: string }> {
	let proc = Bun.spawn(["bun", BIN, ...args], {
		stdout: "pipe",
		stderr: "pipe",
		env: { ...process.env, XDG_CONFIG_HOME: config, CRYOSLEEP_API: w.base },
	});
	let [out, err] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
	]);
	return { code: await proc.exited, out, err };
}

describe("cli", () => {
	test("prints help and refuses unknown input", async () => {
		expect((await cli(["--help"])).out).toContain("cryosleep open <link>");
		let none = await cli([]);
		expect(none.code).toBe(2);
		let unknown = await cli(["fly"]);
		expect(unknown.err).toContain('Unknown command "fly"');
		let bad = await cli(["open", "https://cryosleep.dev/b/nope"]);
		expect(bad.code).toBe(2);
		expect(bad.err).toContain("needs a cryosleep link");
	});

	test("thaws a link and runs a command in it", async () => {
		let vm = await createKernel({ memoryMiB: 256 });
		await vm.exec("sh", ["-c", "echo thawed-$((6*7)) > /root/note"]);
		await settled(vm);
		let snapshot = await vm.snapshot({ stop: true });
		let shared = await blackbox.share(pod.create(snapshot), {
			api: w.base,
			turnstile: "ok",
		});
		let r = await cli([
			"open",
			shared.url,
			"--offline",
			"--exec",
			"cat /root/note; exit 3",
		]);
		expect(r.out.trim()).toBe("thawed-42");
		expect(r.code).toBe(3);
	});

	test("logs out cleanly when not signed in", async () => {
		let r = await cli(["logout"]);
		expect(r.code).toBe(0);
		expect(r.err).toContain("signed out");
	});
});
