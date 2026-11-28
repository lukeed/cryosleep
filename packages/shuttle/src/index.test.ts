import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";

import * as intercom from "@cryosleep/intercom";
import * as pod from "@cryosleep/pod";
import { createKernel } from "unkernel";

import { worker } from "../../../apps/api/src/testing";
import * as shuttle from "./index";

import type { Worker } from "../../../apps/api/src/testing";
import type { KernelInstance } from "unkernel";

setDefaultTimeout(60_000);

const MINUTE = 60_000;
let w: Worker;
let machines: KernelInstance[] = [];

beforeAll(async () => {
	w = await worker((request) =>
		new URL(request.url).hostname === "challenges.cloudflare.com"
			? Response.json({ success: true })
			: undefined,
	);
});

afterAll(async () => {
	for (let vm of machines) vm.stop();
	await w.dispose();
});

async function busy(): Promise<{ vm: KernelInstance; session: string }> {
	let vm = await createKernel({ memoryMiB: 256 });
	machines.push(vm);
	let pty = await vm.spawn(undefined, undefined, {
		cols: 80,
		rows: 24,
		detachable: true,
	});
	let reader = pty.output.getReader();
	void (async () => {
		while (!(await reader.read()).done);
	})();
	await pty.write("cd /tmp && export WHERE=$((7*6)); echo ready\n");
	await new Promise((r) => setTimeout(r, 300));
	return { vm, session: pty.sessionId! };
}

async function check(vm: KernelInstance, session: string): Promise<string> {
	machines.push(vm);
	let host = intercom.host(vm);
	await host.adopt([session]);
	let [a, b] = intercom.pair();
	host.join(a);
	let term = await (
		await intercom.client(b)
	).open({ cols: 80, rows: 24, session });
	let text = "";
	let reader = term.output.getReader();
	term.write("echo at=$(pwd) where=$WHERE\n");
	let end = Date.now() + 10_000;
	while (!/at=\/tmp where=42/.test(text) && Date.now() < end) {
		let chunk = await reader.read();
		if (chunk.done) break;
		text += new TextDecoder().decode(chunk.value);
	}
	return text;
}

describe("shuttle", () => {
	test(
		"suspends and resumes a machine with its shell where it was",
		async () => {
			let { vm, session } = await busy();
			let p = await shuttle.suspend(vm, { title: "laptop" });
			expect(p.manifest.sessions).toEqual([session]);
			expect(await check(await shuttle.resume(p), session)).toMatch(
				/at=\/tmp where=42/,
			);
		},
		MINUTE,
	);

	test(
		"moves a machine through a blackbox link",
		async () => {
			let { vm, session } = await busy();
			let sent = await shuttle.send(vm, { api: w.base, turnstile: "ok" });
			let { vm: moved, pod: p } = await shuttle.receive(sent.url, {
				api: w.base,
			});
			expect(p.manifest.sessions).toEqual([session]);
			expect(await check(moved, session)).toMatch(/at=\/tmp where=42/);
		},
		MINUTE,
	);

	test(
		"moves a machine over a channel with a shared key that never travels",
		async () => {
			let { vm, session } = await busy();
			let key = await pod.key();
			let [a, b] = intercom.pair();
			let wire: string[] = [];
			let send = a.send.bind(a);
			a.send = (m) => {
				wire.push(new TextDecoder("latin1").decode(m));
				send(m);
			};
			let arriving = shuttle.accept(b, { key });
			await shuttle.transmit(await shuttle.suspend(vm), a, { key });
			let p = await arriving;
			expect(wire.join("")).not.toContain(key);
			expect(await check(await shuttle.resume(p), session)).toMatch(
				/at=\/tmp where=42/,
			);
		},
		MINUTE,
	);

	test(
		"sends a pod no faster than the channel drains, and refuses one over the limit",
		async () => {
			let { vm } = await busy();
			let p = await shuttle.suspend(vm);
			let key = await pod.key();
			let [a, b] = intercom.pair();
			let unsent = 0;
			let most = 0;
			let drains = 0;
			let send = a.send.bind(a);
			a.send = (m) => {
				most = Math.max(most, ++unsent);
				send(m);
			};
			a.drain = async () => {
				drains++;
				await new Promise((r) => setTimeout(r, 0));
				unsent = 0;
			};
			let arriving = shuttle.accept(b, { key });
			await shuttle.transmit(p, a, { key });
			expect((await arriving).manifest).toEqual(p.manifest);
			expect(drains).toBeGreaterThan(1);
			expect(most).toBeLessThanOrEqual(2);

			let [c, d] = intercom.pair();
			let refused = shuttle.accept(d, { key, max: 1024 });
			let sending = shuttle.transmit(p, c, { key });
			await expect(refused).rejects.toThrow("over the limit");
			await sending;
		},
		MINUTE,
	);

	test(
		"resumes a machine that had a network where there is none, offline",
		async () => {
			let vm = await createKernel({ memoryMiB: 256, net: shuttle.offline });
			machines.push(vm);
			await vm.exec("sh", ["-c", "echo had-net > /root/n"]);
			let p = await shuttle.suspend(vm);
			let back = await shuttle.resume(p);
			machines.push(back);
			expect((await back.exec("cat", ["/root/n"])).stdout.trim()).toBe(
				"had-net",
			);
		},
		MINUTE,
	);

	test(
		"refuses a pod from another unkernel version",
		async () => {
			let { vm } = await busy();
			let p = await shuttle.suspend(vm);
			let foreign = {
				...p,
				manifest: {
					...p.manifest,
					kernel: { ...p.manifest.kernel, unkernel: "0.0.1" },
				},
			};
			await expect(shuttle.resume(foreign)).rejects.toThrow(
				"cannot resume here: made with unkernel 0.0.1",
			);
		},
		MINUTE,
	);
});
