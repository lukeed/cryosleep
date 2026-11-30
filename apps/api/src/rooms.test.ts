import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";

import { worker } from "./testing";

import type { Worker } from "./testing";

setDefaultTimeout(60_000);

let w: Worker;
let access = "";
let turn = { up: false, calls: 0 };

beforeAll(async () => {
	w = await worker(
		async (request) => {
			let url = new URL(request.url);
			if (url.hostname === "challenges.cloudflare.com")
				return Response.json({ success: true });
			if (url.href === "https://api.github.com/applications/client-id/token")
				return Response.json({ user: { id: 9, login: "host" } });
			if (url.hostname === "rtc.live.cloudflare.com") {
				turn.calls++;
				return turn.up
					? Response.json({ iceServers: [{ urls: "turn:turn.example" }] })
					: new Response("down", { status: 503 });
			}
		},
		{ TURN_KEY_ID: "turn-id", TURN_KEY_TOKEN: "turn-token" },
	);
	let res = await w.fetch("/auth/token", {
		method: "POST",
		body: JSON.stringify({ github_token: "gh" }),
		headers: { "content-type": "application/json" },
	});
	access = ((await res.json()) as { access: string }).access;
});

afterAll(() => w.dispose());

async function sha(text: string): Promise<string> {
	let d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return [...new Uint8Array(d)]
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

async function proof(secret: string): Promise<string> {
	return sha(secret);
}

async function open(
	secret: string,
	headers: Record<string, string> = { authorization: `Bearer ${access}` },
): Promise<{ status: number; id: string; json(): Promise<unknown> }> {
	let id = await sha(await proof(secret));
	let res = await w.fetch("/api/rooms", {
		method: "POST",
		body: JSON.stringify({ id }),
		headers: { "content-type": "application/json", ...headers },
	});
	return { status: res.status, id, json: () => res.json() };
}

type Socket = {
	send(data: string | Uint8Array<ArrayBuffer>): void;
	next(t?: string): Promise<Record<string, unknown>>;
	binary(): Promise<Uint8Array>;
	closed: Promise<number>;
	/** Why the room closed this socket. */
	reason(): string;
	close(): void;
};

async function connect(id: string): Promise<Socket> {
	let res = await w.fetch(`/api/rooms/${id}/ws`, {
		headers: { upgrade: "websocket" },
	});
	let ws = res.webSocket;
	if (!ws) throw new Error(`no websocket: ${res.status}`);
	ws.accept();
	let inbox: Record<string, unknown>[] = [];
	let bins: Uint8Array[] = [];
	let { promise: closed, resolve } = Promise.withResolvers<number>();
	ws.addEventListener("message", (e: { data: unknown }) => {
		if (typeof e.data === "string") inbox.push(JSON.parse(e.data));
		else bins.push(new Uint8Array(e.data as ArrayBuffer));
	});
	let reason = "";
	ws.addEventListener("close", (e: { code: number; reason: string }) => {
		reason = e.reason;
		resolve(e.code);
	});
	let wait = async <T>(pick: () => T | undefined): Promise<T> => {
		for (let i = 0; i < 200; i++) {
			let got = pick();
			if (got !== undefined) return got;
			await new Promise((r) => setTimeout(r, 10));
		}
		throw new Error(`timed out; inbox ${JSON.stringify(inbox)}`);
	};
	return {
		send: (data) => ws.send(data),
		next: (t) =>
			wait(() => {
				let i = inbox.findIndex((m) => !t || m.t === t);
				return i === -1 ? undefined : inbox.splice(i, 1)[0];
			}),
		binary: () => wait(() => bins.shift()),
		closed,
		reason: () => reason,
		close: () => ws.close(1000, "bye"),
	};
}

describe("rooms", () => {
	test("hand out TURN servers, keep them an hour, and retry when the service failed", async () => {
		let secret = "turn secret";
		let { id } = await open(secret);
		let welcome = async () => {
			let s = await connect(id);
			s.send(
				JSON.stringify({ t: "join", proof: await proof(secret), name: "t" }),
			);
			let msg = await s.next("welcome");
			s.close();
			return msg.ice;
		};
		turn = { up: false, calls: 0 };
		expect(await welcome()).toEqual([]);
		turn.up = true;
		expect(await welcome()).toEqual([{ urls: "turn:turn.example" }]);
		expect(await welcome()).toEqual([{ urls: "turn:turn.example" }]);
		expect(turn.calls).toBe(2);
		turn.up = false;
	});

	test("refuse a socket for a room that was never opened", async () => {
		let res = await w.fetch(`/api/rooms/${await sha("never")}/ws`, {
			headers: { upgrade: "websocket" },
		});
		expect(res.status).toBe(404);
	});

	test("close sockets that skip the join or know the wrong secret", async () => {
		let { id } = await open("right secret");
		let early = await connect(id);
		early.send(JSON.stringify({ t: "claim" }));
		expect(await early.closed).toBe(4001);
		let wrong = await connect(id);
		wrong.send(
			JSON.stringify({
				t: "join",
				proof: await proof("wrong secret"),
				name: "x",
			}),
		);
		expect(await wrong.closed).toBe(4003);
	});

	test("signal between peers, elect and hand off the host, and relay bytes", async () => {
		let secret = "shared secret 123";
		let { status, id } = await open(secret);
		expect(status).toBe(201);

		let alice = await connect(id);
		alice.send(
			JSON.stringify({ t: "join", proof: await proof(secret), name: "alice" }),
		);
		let a = await alice.next("welcome");
		expect(a).toMatchObject({ peers: [], host: null, ice: [] });

		let bob = await connect(id);
		bob.send(
			JSON.stringify({
				t: "join",
				proof: await proof(secret),
				name: "bob",
				runs: false,
			}),
		);
		let b = await bob.next("welcome");
		expect(b.peers).toEqual([
			{ id: a.you, name: "alice", host: false, runs: true },
		]);
		expect(await alice.next("peer")).toEqual({
			t: "peer",
			peer: { id: b.you, name: "bob", host: false, runs: false },
		});

		alice.send(JSON.stringify({ t: "claim" }));
		expect(await alice.next("host")).toEqual({ t: "host", id: a.you });
		expect(await bob.next("host")).toEqual({ t: "host", id: a.you });
		bob.send(JSON.stringify({ t: "claim" }));
		expect(await bob.next("host")).toEqual({ t: "host", id: a.you });

		bob.send(
			JSON.stringify({ t: "signal", to: a.you, data: { sdp: "offer" } }),
		);
		expect(await alice.next("signal")).toEqual({
			t: "signal",
			from: b.you,
			data: { sdp: "offer" },
		});

		let payload = new Uint8Array([
			...new TextEncoder().encode(String(a.you)),
			1,
			2,
			3,
		]);
		bob.send(payload);
		let got = await alice.binary();
		expect(new TextDecoder().decode(got.subarray(0, 8))).toBe(String(b.you));
		expect([...got.subarray(8)]).toEqual([1, 2, 3]);

		alice.send(JSON.stringify({ t: "handoff", to: b.you }));
		expect(await bob.next("host")).toEqual({ t: "host", id: b.you });
		expect(await alice.next("host")).toEqual({ t: "host", id: b.you });

		bob.close();
		expect(await alice.next("left")).toEqual({ t: "left", id: b.you });
		expect(await alice.next("host")).toEqual({ t: "host", id: null });
	});

	test("a free room says its limits, and turns a fifth person away with why", async () => {
		let secret = "free room secret";
		let { status, id } = await open(secret, {
			"cf-connecting-ip": "192.0.2.40",
		});
		expect(status).toBe(201);
		let first = await connect(id);
		first.send(
			JSON.stringify({ t: "join", proof: await proof(secret), name: "a" }),
		);
		let welcome = await first.next("welcome");
		let closes = Date.parse(
			String((welcome.limits as { closes: string }).closes),
		);
		expect(welcome.limits).toMatchObject({ peers: 4 });
		expect(closes - Date.now()).toBeGreaterThan(3500_000);
		expect(closes - Date.now()).toBeLessThanOrEqual(3600_000);
		for (let name of ["b", "c", "d"]) {
			let s = await connect(id);
			s.send(JSON.stringify({ t: "join", proof: await proof(secret), name }));
			await s.next("welcome");
		}
		let fifth = await connect(id);
		fifth.send(
			JSON.stringify({ t: "join", proof: await proof(secret), name: "e" }),
		);
		expect(await fifth.closed).toBe(4029);
		expect(fifth.reason()).toContain("free rooms hold 4 people");
	});

	test("limit anonymous rooms and refuse ci", async () => {
		let free = { "cf-connecting-ip": "192.0.2.9" };
		for (let i = 0; i < 10; i++)
			expect((await open(`free ${i}`, free)).status).toBe(201);
		let ask = await open("free 11", free);
		expect(ask.status).toBe(428);
		expect(await ask.json()).toMatchObject({ code: "check" });

		for (let i = 0; i < 5; i++)
			expect(
				(
					await open(`anon ${i}`, {
						"cf-turnstile-response": "ok",
						"cf-connecting-ip": "192.0.2.5",
					})
				).status,
			).toBe(201);
		expect(
			(
				await open("anon 6", {
					"cf-turnstile-response": "ok",
					"cf-connecting-ip": "192.0.2.5",
				})
			).status,
		).toBe(429);
	});
});
