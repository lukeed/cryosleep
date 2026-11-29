import * as intercom from "@cryosleep/intercom";
import { createKernel, NetStack } from "unkernel";

import image from "../distro.json";
import * as auth from "./auth";
import { DOH, KERNEL, TCP } from "./config";
import * as activity from "./activity";
import * as net from "./net";

import type { Hosted } from "@cryosleep/bridge";
import type { Client, Host } from "@cryosleep/intercom";
import type { Manifest } from "@cryosleep/pod";
import type { KernelInstance } from "unkernel";
import type { Activity } from "./activity";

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

/** A machine and what its network does, when it has one. */
export type Booted = { vm: KernelInstance; activity: Activity | undefined };

/**
 * A network device whose traffic goes through the Wisp server, on or off as `allowed` says and switchable while the machine runs. Turning it off cuts open connections. 10.0.2.2 reaches the server's own loopback, which only a local development server allows.
 * @example let { device, activity } = machine.network(false);
 */
export function network(allowed: boolean): {
	device: NetStack;
	activity: Activity;
} {
	let cut = () => {};
	let log = activity.create(allowed, () => cut());
	let backend = net.backend({
		url: TCP,
		token: auth.token,
		doh: DOH,
		allow: () => log.allowed(),
		observe: (e) => log.record(e),
	});
	cut = () => backend.close?.();
	return {
		device: new NetStack({ backend, hostLoopback: true }),
		activity: log,
	};
}

/**
 * Boots Alpine in this tab, with a network that is on when signed in. Signed out, it has none.
 * @example let { vm, activity } = await machine.boot(stage => setStatus(stage));
 */
export async function boot(
	stage: (name: string) => void = () => {},
): Promise<Booted> {
	let link = auth.user() ? network(true) : undefined;
	stage("warming the kernel");
	let vm = await createKernel({
		kernel: KERNEL,
		distro: image.path,
		memoryMiB: 512,
		net: link?.device,
	});
	stage("waking alpine");
	await vm.exec("true");
	return { vm, activity: link?.activity };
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
