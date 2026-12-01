import * as intercom from "@cryosleep/intercom";
import * as shuttle from "@cryosleep/shuttle";

import type { Client, Host, Machine } from "@cryosleep/intercom";
import type { Manifest, Pod } from "@cryosleep/pod";
import type { Machine as Freezable } from "@cryosleep/shuttle";
import type { Room } from "./room";

export type Hosted = Machine & Freezable & { stop?(): void };

export type Hosting = {
	vm: Hosted;
	host: Host;
	/** The distro the machine runs, when it came from a pod that named one. */
	distro?: Manifest.Distro;
	/** The unkernel version the machine runs, when it is an older build. */
	unkernel?: string;
	/** Stops sharing; the machine keeps running. */
	stop(): Promise<void>;
};

/**
 * Hosts `vm` in the room: claims the host role and shares its terminals with
 * every peer, now and later. Pass the intercom host that already serves this
 * tab, so everyone shares the same sessions.
 *
 * @example
 * 	let hosting = bridge.serve(room, vm, localHost);
 */
export function serve(
	room: Room,
	vm: Hosted,
	host: Host = intercom.host(vm),
): Hosting {
	let active = true;
	let joined = new Set<string>();
	let add = async (id: string) => {
		if (!active || joined.has(id)) return;
		joined.add(id);
		host.join(await room.peer(id).channel("intercom"));
	};
	room.claim();
	for (let p of room.peers()) void add(p.id);
	room.watch((e) => {
		if (e.t === "peer") void add(e.peer.id);
		if (e.t === "left") joined.delete(e.id);
	});
	return {
		vm,
		host,
		async stop() {
			active = false;
			await host.close();
		},
	};
}

/**
 * How long a hand-off waits for the receiver to say it resumed the machine,
 * once the pod is sent, in ms.
 */
const RECEIPT_MS = 120_000;

type Receipt = { ok: true } | { ok: false; why: string };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function message(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function receipt(bytes: Uint8Array): Receipt | undefined {
	try {
		var value: unknown = JSON.parse(decoder.decode(bytes));
	} catch {
		return;
	}
	if (typeof value !== "object" || value === null || !("ok" in value)) return;
	if (value.ok === true) return { ok: true };
	return {
		ok: false,
		why: "why" in value ? String(value.why) : "it could not resume the machine",
	};
}

/**
 * Listens for the receiver's word on a hand-off: `answer` resolves when it
 * resumed the machine, and rejects when it failed, left, or stayed quiet past
 * `deadline(ms)`.
 */
async function listen(
	room: Room,
	to: string,
): Promise<{
	answer: Promise<void>;
	deadline(ms: number): void;
	done(): void;
}> {
	let channel = await room.peer(to).channel("receipt");
	let { promise: answer, resolve, reject } = Promise.withResolvers<void>();
	let settled = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let settle = (fn: () => void) => {
		if (settled) return;
		settled = true;
		clearTimeout(timer);
		fn();
	};
	channel.receive((bytes) => {
		let r = receipt(bytes);
		if (!r) return;
		settle(() =>
			r.ok
				? resolve()
				: reject(new Error(`the receiver could not resume it: ${r.why}`)),
		);
	});
	room.watch((e) => {
		if (e.t === "left" && e.id === to)
			settle(() => reject(new Error("the receiver left")));
	});
	return {
		answer,
		deadline(ms) {
			timer = setTimeout(
				() =>
					settle(() =>
						reject(
							new Error(`the receiver did not resume it within ${ms / 1000} s`),
						),
					),
				ms,
			);
		},
		done: () => settle(() => resolve()),
	};
}

/**
 * Hands the machine to peer `to`, in two steps. The machine pauses at a
 * snapshot while the pod travels, encrypted with the room secret, and the
 * receiver resumes it. Once the receiver says it did, this machine stops and
 * the host role passes. If it fails, leaves, or says nothing in time, this
 * machine goes on from where it paused, still hosting, and `handoff` rejects.
 * Returns the sealed pod it sent: `pod.open(data, room.secret)` resumes a copy
 * of it. A machine that booted from a distro needs its `distro` (a handed-over
 * one already knows it).
 *
 * @example
 * 	let data = await bridge.handoff(room, hosting, nextPeer, { distro });
 */
export async function handoff(
	room: Room,
	hosting: Hosting,
	to: string,
	options: {
		distro?: Manifest.Distro;
		progress?: (sent: number, total: number) => void;
		/**
		 * How long to wait for the receiver, once the pod is sent, in ms. @default
		 * 120000
		 */
		patience?: number;
	} = {},
): Promise<Blob> {
	let sent: Blob | undefined;
	let failure: unknown;
	let receiver = await listen(room, to);
	receiver.answer.catch(() => {});
	await shuttle
		.suspend(hosting.vm, {
			distro: options.distro ?? hosting.distro,
			unkernel: hosting.unkernel,
			async hold(p) {
				try {
					sent = await shuttle.transmit(
						p,
						await room.peer(to).channel("shuttle"),
						{ key: room.secret, progress: options.progress },
					);
					receiver.deadline(options.patience ?? RECEIPT_MS);
					await receiver.answer;
					await hosting.stop();
					return "stop";
				} catch (err) {
					failure = err;
					return "continue";
				} finally {
					receiver.done();
				}
			},
		})
		.catch((err: unknown) => void (failure ??= err))
		.finally(() => receiver.done());
	if (failure !== undefined || !sent)
		throw new Error(`The hand-off failed: ${message(failure)}`, {
			cause: failure,
		});
	room.handoff(to);
	return sent;
}

/**
 * Waits for the host to hand its machine over. When a pod arrives, resumes it
 * with `resume`, adopts its terminals, hosts, and tells the sender. When it
 * can't, it tells the sender, which keeps the machine, and calls `failed`.
 *
 * @example
 * 	bridge.follow(room, { resume: (p) => shuttle.resume(p, { kernel: "/unkernel.wasm" }), hosting: (h) => show(h) });
 */
export function follow(
	room: Room,
	options: {
		resume(p: Pod): Promise<Hosted>;
		hosting(h: Hosting): void;
		failed?(err: unknown): void;
		progress?: (got: number, total: number) => void;
	},
): void {
	let current: string | null = null;
	let arm = async (id: string | null) => {
		if (!id || id === room.you) return void (current = null);
		if (id === current) return;
		current = id;
		let p = await shuttle.accept(await room.peer(id).channel("shuttle"), {
			key: room.secret,
			progress: options.progress,
		});
		let reply = await room.peer(id).channel("receipt");
		let vm: Hosted | undefined;
		try {
			vm = await options.resume(p);
			let hosting = {
				...serve(room, vm),
				distro: p.manifest.distro,
				unkernel: p.manifest.kernel.unkernel,
			};
			await hosting.host.adopt(p.manifest.sessions);
			reply.send(encoder.encode(JSON.stringify({ ok: true })));
			options.hosting(hosting);
		} catch (err) {
			vm?.stop?.();
			reply.send(
				encoder.encode(JSON.stringify({ ok: false, why: message(err) })),
			);
			current = null;
			options.failed?.(err);
			void arm(room.host()).catch(() => {});
		}
	};
	void arm(room.host()).catch(() => {});
	room.watch((e) => {
		if (e.t === "host") void arm(e.id).catch(() => {});
	});
}

/**
 * Views the host's terminals, and moves to the new host after a hand-off.
 *
 * @example
 * 	bridge.view(room, { name: "bob", client: (c) => render(c) });
 */
export function view(
	room: Room,
	options: { name?: string; client(c: Client, host: string): void },
): void {
	let current: string | null = null;
	let connect = async (id: string | null) => {
		if (!id || id === room.you || id === current) return;
		current = id;
		let c = await intercom.client(await room.peer(id).channel("intercom"), {
			name: options.name,
		});
		if (current === id) options.client(c, id);
	};
	void connect(room.host()).catch(() => {});
	room.watch((e) => {
		if (e.t === "host") void connect(e.id).catch(() => {});
	});
}
