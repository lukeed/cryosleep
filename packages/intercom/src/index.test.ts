import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";

import { createKernel } from "unkernel";

import * as frame from "./frame";
import * as intercom from "./index";

import type { KernelInstance } from "unkernel";
import type { Term } from "./index";

setDefaultTimeout(60_000);

let machines: KernelInstance[] = [];

afterEach(() => {
	for (let vm of machines.splice(0)) vm.stop();
});

async function machine(
	restore?: Awaited<ReturnType<KernelInstance["snapshot"]>>,
): Promise<KernelInstance> {
	let vm = await createKernel(restore ? { restore } : { memoryMiB: 256 });
	machines.push(vm);
	return vm;
}

async function viewer(
	h: intercom.Host,
	name: string,
): Promise<intercom.Client> {
	let [a, b] = intercom.pair();
	h.join(a);
	return intercom.client(b, { name });
}

function reader(term: Term): (pattern: RegExp, ms?: number) => Promise<string> {
	let text = "";
	let decoder = new TextDecoder();
	let r = term.output.getReader();
	let more = (async () => {
		for (let chunk = await r.read(); !chunk.done; chunk = await r.read())
			text += decoder.decode(chunk.value, { stream: true });
	})();
	void more;
	return async (pattern, ms = 10_000) => {
		let end = Date.now() + ms;
		while (!pattern.test(text)) {
			if (Date.now() > end)
				throw new Error(
					`timed out waiting for ${pattern}; got ${JSON.stringify(text.slice(-300))}`,
				);
			await new Promise((res) => setTimeout(res, 20));
		}
		return text;
	};
}

describe("intercom", () => {
	test("two viewers share one shell, and a late viewer sees the scrollback", async () => {
		let h = intercom.host(await machine());
		let alice = await viewer(h, "alice");
		let a = await alice.open({ cols: 100, rows: 30 });
		let seenA = reader(a);
		a.write("echo one-$((40+2))\n");
		await seenA(/one-42/);

		let bob = await viewer(h, "bob");
		expect(bob.sessions().map((s) => s.id)).toEqual([a.id]);
		let b = await bob.open({ cols: 100, rows: 30, session: a.id });
		let seenB = reader(b);
		await seenB(/one-42/);

		b.write("echo two-$((50+5))\n");
		await seenA(/two-55/);
		await seenB(/two-55/);
		expect(h.sessions()[0]!.viewers).toBe(2);
	});

	test("replays history without the terminal queries in it, so no terminal answers them twice", async () => {
		let h = intercom.host(await machine());
		let alice = await viewer(h, "alice");
		let a = await alice.open({ cols: 100, rows: 30 });
		let seenA = reader(a);
		a.write("printf 'q1\\033[6nq2\\033[cq3\\033]11;?\\007q4\\033[31mred\\n'\n");
		await seenA(/q1\x1b\[6nq2\x1b\[cq3\x1b\]11;\?\x07q4/);

		let bob = await viewer(h, "bob");
		let b = await bob.open({ cols: 100, rows: 30, session: a.id });
		let replayed = await reader(b)(/q1q2q3q4\x1b\[31mred/);
		expect(replayed).not.toContain("\x1b[6n");
	});

	test("tells everyone who is on each terminal, and who is typing", async () => {
		let h = intercom.host(await machine(), { typing: 300 });
		let alice = await viewer(h, "alice");
		let bob = await viewer(h, "bob");
		expect(bob.name).toBe("bob");
		let a = await alice.open({ cols: 80, rows: 24 });
		let b = await bob.open({ cols: 80, rows: 24, session: a.id });
		reader(a);
		reader(b);
		let seen: intercom.Session[][] = [];
		alice.watch((list) => seen.push(list));
		let until = async (ok: (s: intercom.Session) => boolean) => {
			let end = Date.now() + 5000;
			while (!alice.sessions().some(ok)) {
				if (Date.now() > end) throw new Error(JSON.stringify(alice.sessions()));
				await new Promise((res) => setTimeout(res, 20));
			}
		};
		await until((s) => s.crew.join() === "alice,bob");
		b.write("e");
		await until((s) => s.typing === "bob");
		b.write("cho hi\n");
		await until((s) => s.typing === undefined);
		expect(seen.filter((l) => l[0]?.typing === "bob").length).toBeLessThan(4);
	});

	test("only one viewer answers the shell's terminal questions, and answers are not typing", async () => {
		let h = intercom.host(await machine(), { typing: 5000 });
		let alice = await viewer(h, "alice");
		let bob = await viewer(h, "bob");
		let a = await alice.open({ cols: 80, rows: 24 });
		let b = await bob.open({ cols: 80, rows: 24, session: a.id });
		let seenA = reader(a);
		reader(b);
		a.write("cat -v\n");
		await new Promise((res) => setTimeout(res, 300));
		b.write("\x1b[3;9R");
		a.write("\x1b[4;9R");
		await new Promise((res) => setTimeout(res, 300));
		expect(alice.sessions()[0]?.typing).toBe("alice");
		b.write("\x1b[5;9R");
		await new Promise((res) => setTimeout(res, 300));
		expect(alice.sessions()[0]?.typing).toBe("alice");
		a.write("x\n");
		let text = await seenA(/\^\[\[4;9Rx/);
		expect(text).not.toContain("^[[3;9R");
		expect(text).not.toContain("^[[5;9R");
	});

	test("keys typed right after the cursor answer for row 1 reach the shell", async () => {
		let h = intercom.host(await machine());
		let c = await viewer(h, "ripley");
		let t = await c.open({ cols: 80, rows: 24 });
		let seen = reader(t);
		await seen(/\x1b\[6n/);
		t.write("\x1b[1;5R");
		t.write("echo first-keys-$((6*7))\r");
		await seen(/first-keys-42\r\n[\s\S]*\x1b\[6n/);
		t.write("\x1b[1;3R");
		t.write("echo again-keys-$((7*7))\r");
		await seen(/again-keys-49\r\n/);
	});

	test("writes a cursor answer for row 1 as row 01, and passes other answers as they are", async () => {
		let h = intercom.host(await machine());
		let c = await viewer(h, "ripley");
		let t = await c.open({ cols: 80, rows: 24 });
		let seen = reader(t);
		t.write("cat -v\n");
		await new Promise((res) => setTimeout(res, 300));
		t.write("\x1b[1;5R\x1b[11;5R\x1b[?1;5R\x1b[1;40R");
		t.write("x\n");
		await seen(/\^\[\[01;5R\^\[\[11;5R\^\[\[\?1;5R\^\[\[01;40Rx/);
	});

	test("a resumed session drops the shell's old terminal questions until someone types", async () => {
		let out!: ReadableStreamDefaultController<Uint8Array>;
		let encoder = new TextEncoder();
		let pty = {
			pid: 1,
			sessionId: "s1",
			cols: 80,
			rows: 24,
			output: new ReadableStream<Uint8Array>({
				start: (c) => void (out = c),
			}),
			write: async () => {},
			resize() {},
			ended: new Promise(() => {}),
		};
		let vm = {
			spawn: () => Promise.reject(new Error("unused")),
			attach: async () => pty,
		} as unknown as intercom.Machine;
		let h = intercom.host(vm);
		let client = await viewer(h, "a");
		await h.adopt(["s1"]);
		let t = await client.open({ cols: 80, rows: 24, session: "s1" });
		let seen = reader(t);
		out.enqueue(encoder.encode("old prompt \x1b[6n"));
		let replayed = await seen(/old prompt/);
		expect(replayed).not.toContain("\x1b[6n");

		t.write("x");
		while (client.sessions()[0]?.typing !== "a") {
			await new Promise((res) => setTimeout(res, 10));
		}
		out.enqueue(encoder.encode("new prompt \x1b[6n"));
		await seen(/new prompt \x1b\[6n/);
	});

	test("a viewer that falls behind skips ahead to the screen instead of queueing everything", async () => {
		let h = intercom.host(await machine(), { scrollback: 64 * 1024 });
		let alice = await viewer(h, "alice");
		let a = await alice.open({ cols: 100, rows: 30 });
		let seenA = reader(a);

		let [up, down] = intercom.pair();
		let gate = Promise.resolve();
		let open = () => {};
		up.drain = () => gate;
		h.join(up);
		let bob = await intercom.client(down, { name: "bob" });
		let b = await bob.open({ cols: 100, rows: 30, session: a.id });
		let received = 0;
		let text = "";
		let decoder = new TextDecoder();
		void (async () => {
			let r = b.output.getReader();
			for (let c = await r.read(); !c.done; c = await r.read()) {
				received += c.value.length;
				text += decoder.decode(c.value, { stream: true });
			}
		})();

		gate = new Promise((r) => (open = r));
		a.write(
			"head -c 4000000 /dev/zero | tr '\\0' x; echo; echo flood-$((3*3))\n",
		);
		await seenA(/flood-9/, 30_000);
		open();
		let end = Date.now() + 10_000;
		while (!/flood-9/.test(text) && Date.now() < end)
			await new Promise((r) => setTimeout(r, 20));
		expect(text).toMatch(/flood-9/);
		expect(text).toContain("\x1bc");
		expect(received).toBeLessThan(2_000_000);
	});

	test("uses the smallest size among viewers", async () => {
		let h = intercom.host(await machine());
		let big = await (await viewer(h, "big")).open({ cols: 120, rows: 40 });
		let small = await (
			await viewer(h, "small")
		).open({ cols: 80, rows: 24, session: big.id });
		let seen = reader(big);
		reader(small);
		big.write("stty size\n");
		await seen(/24 80/);
		small.leave();
		await new Promise((res) => setTimeout(res, 50));
		big.write("stty size\n");
		await seen(/40 120/);
		expect(h.sessions()[0]).toMatchObject({ cols: 120, rows: 40, viewers: 1 });
	});

	test("tells every viewer when the shell ends", async () => {
		let h = intercom.host(await machine());
		let alice = await viewer(h, "alice");
		let bob = await viewer(h, "bob");
		let a = await alice.open({ cols: 80, rows: 24 });
		let b = await bob.open({ cols: 80, rows: 24, session: a.id });
		reader(a);
		reader(b);
		let changes: number[] = [];
		bob.watch((list) => changes.push(list.length));
		a.write("exit 3\n");
		expect(await a.ended).toEqual({ type: "exit", code: 3 });
		expect(await b.ended).toEqual({ type: "exit", code: 3 });
		await new Promise((res) => setTimeout(res, 20));
		expect(h.sessions()).toEqual([]);
		expect(changes.at(-1)).toBe(0);
	});

	test("a viewer that stopped reading still hears the shell end, without errors", async () => {
		let h = intercom.host(await machine());
		let alice = await viewer(h, "alice");
		let bob = await viewer(h, "bob");
		let a = await alice.open({ cols: 80, rows: 24 });
		let b = await bob.open({ cols: 80, rows: 24, session: a.id });
		reader(a);
		await b.output.cancel();
		a.write("echo after-cancel; exit 2\n");
		expect(await a.ended).toEqual({ type: "exit", code: 2 });
		expect(await b.ended).toEqual({ type: "exit", code: 2 });
	});

	test("rejects bad requests and ignores junk", async () => {
		let h = intercom.host(await machine(), { limit: 1 });
		let [a, b] = intercom.pair();
		h.join(a);
		b.send(new Uint8Array([0xff, 1, 2, 3]));
		b.send(new Uint8Array([1]));
		b.send(
			frame.encode(frame.Kind.Open, 0, new TextEncoder().encode("{not json")),
		);
		let c = await intercom.client(b, { name: "x" });
		await expect(
			c.open({ cols: 80, rows: 24, session: "nope" }),
		).rejects.toThrow("no session nope");
		await expect(c.open({ cols: 0, rows: 24 })).rejects.toThrow(
			"whole-number cols and rows",
		);
		await c.open({ cols: 80, rows: 24 });
		await expect(c.open({ cols: 80, rows: 24 })).rejects.toThrow(
			"at most 1 sessions",
		);
	});

	test("a new host adopts sessions that a closed host left running", async () => {
		let vm = await machine();
		let first = intercom.host(vm);
		let t = await (await viewer(first, "a")).open({ cols: 80, rows: 24 });
		let seen = reader(t);
		t.write("export KEPT=$((6*7)); echo ready\n");
		await seen(/ready/);
		await first.close();

		let second = intercom.host(vm);
		await second.adopt([t.id]);
		let again = await (
			await viewer(second, "b")
		).open({ cols: 80, rows: 24, session: t.id });
		let seenAgain = reader(again);
		again.write("echo kept=$KEPT\n");
		await seenAgain(/kept=42/);
	});

	test("sessions survive a snapshot and restore on another machine", async () => {
		let vm = await machine();
		let h = intercom.host(vm);
		let t = await (await viewer(h, "a")).open({ cols: 80, rows: 24 });
		let seen = reader(t);
		t.write("cd /tmp && export MOVED=yes; echo saved\n");
		await seen(/saved/);
		await h.close();
		let snapshot = await vm.snapshot({ stop: true });

		let moved = await machine(snapshot);
		let h2 = intercom.host(moved);
		await h2.adopt([t.id]);
		let back = await (
			await viewer(h2, "b")
		).open({ cols: 80, rows: 24, session: t.id });
		let seenBack = reader(back);
		back.write("echo $MOVED in $(pwd)\n");
		await seenBack(/yes in \/tmp/);
	});
});
