import * as intercom from "@cryosleep/intercom";
import { createKernel, NetStack } from "unkernel";

import image from "../distro.json";
import * as auth from "./auth";
import { DOH, KERNEL, TCP } from "./config";
import * as net from "./net";

import type { Hosted } from "@cryosleep/bridge";
import type { Client, Host } from "@cryosleep/intercom";
import type { Manifest } from "@cryosleep/pod";
import type { KernelInstance } from "unkernel";

export type Local = {
	vm: Hosted;
	host: Host;
	client: Client;
};

/**
 * The distro this site boots, as a pod records it.
 * @example pod.create(snapshot, { distro: machine.distro() })
 */
export function distro(): Manifest.Distro {
	return {
		name: image.name,
		url: new URL(image.path, location.origin).href,
		sha256: image.sha256,
		size: image.size,
	};
}

/**
 * A network for a machine booted now: TCP through the Wisp server when signed in, none when signed out. 10.0.2.2 reaches the server's own loopback, which only a local development server allows.
 * @example createKernel({ net: machine.network() })
 */
export function network(): NetStack | undefined {
	if (!auth.user()) return;
	return new NetStack({
		backend: net.backend({ url: TCP, token: auth.token, doh: DOH }),
		hostLoopback: true,
	});
}

/**
 * Boots Alpine in this tab, with a network when signed in.
 * @example let vm = await machine.boot(stage => setStatus(stage));
 */
export async function boot(
	stage: (name: string) => void = () => {},
): Promise<KernelInstance> {
	stage("warming the kernel");
	let vm = await createKernel({
		kernel: KERNEL,
		distro: image.path,
		memoryMiB: 512,
		net: network(),
	});
	stage("waking alpine");
	await vm.exec("true");
	return vm;
}

/**
 * Shares `vm`'s terminals with this tab itself, the same way remote viewers see them.
 * @example let local = await machine.attach(vm);
 */
export async function attach(
	vm: Hosted,
	host = intercom.host(vm),
): Promise<Local> {
	let [a, b] = intercom.pair();
	host.join(a);
	return { vm, host, client: await intercom.client(b, { name: "you" }) };
}
