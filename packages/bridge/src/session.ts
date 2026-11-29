import * as intercom from "@cryosleep/intercom";
import * as shuttle from "@cryosleep/shuttle";

import type { Client, Host, Machine } from "@cryosleep/intercom";
import type { Manifest, Pod } from "@cryosleep/pod";
import type { Machine as Freezable } from "@cryosleep/shuttle";
import type { Room } from "./room";

export type Hosted = Machine & Freezable;

export type Hosting = {
	vm: Hosted;
	host: Host;
	/** The distro the machine runs, when it came from a pod that named one. */
	distro?: Manifest.Distro;
	/** Stops sharing; the machine keeps running. */
	stop(): Promise<void>;
};

/**
 * Hosts `vm` in the room: claims the host role and shares its terminals with every peer, now and later. Pass the intercom host that already serves this tab, so everyone shares the same sessions.
 * @example let hosting = bridge.serve(room, vm, localHost);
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
 * Hands the machine to peer `to`: freezes it, sends the pod encrypted with the room secret, then passes the host role. A machine that booted from a distro needs its `distro` (a handed-over one already knows it), or the pod cannot resume.
 * @example await bridge.handoff(room, hosting, nextPeer, { distro });
 */
export async function handoff(
	room: Room,
	hosting: Hosting,
	to: string,
	options: {
		distro?: Manifest.Distro;
		progress?: (sent: number, total: number) => void;
	} = {},
): Promise<void> {
	await hosting.stop();
	let p = await shuttle.suspend(hosting.vm, {
		distro: options.distro ?? hosting.distro,
	});
	await shuttle.transmit(p, await room.peer(to).channel("shuttle"), {
		key: room.secret,
		progress: options.progress,
	});
	room.handoff(to);
}

/**
 * Waits for the host to hand its machine over. When a pod arrives, resumes it with `resume`, adopts its terminals, and hosts.
 * @example bridge.follow(room, { resume: (p) => shuttle.resume(p, { kernel: "/unkernel.wasm" }), hosting: (h) => show(h) });
 */
export function follow(
	room: Room,
	options: {
		resume(p: Pod): Promise<Hosted>;
		hosting(h: Hosting): void;
		progress?: (got: number, total: number) => void;
	},
): void {
	let armed = new Set<string>();
	let arm = async (id: string | null) => {
		if (!id || id === room.you || armed.has(id)) return;
		armed.add(id);
		let p = await shuttle.accept(await room.peer(id).channel("shuttle"), {
			key: room.secret,
			progress: options.progress,
		});
		let vm = await options.resume(p);
		let hosting = { ...serve(room, vm), distro: p.manifest.distro };
		await hosting.host.adopt(p.manifest.sessions);
		options.hosting(hosting);
	};
	void arm(room.host()).catch(() => {});
	room.watch((e) => {
		if (e.t === "host") void arm(e.id).catch(() => {});
	});
}

/**
 * Views the host's terminals, and moves to the new host after a hand-off.
 * @example bridge.view(room, { name: "bob", client: (c) => render(c) });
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
