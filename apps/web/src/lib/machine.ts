import * as intercom from "@cryosleep/intercom";
import * as pod from "@cryosleep/pod";
import * as shuttle from "@cryosleep/shuttle";
import { createKernel, NetStack } from "unkernel";

import image from "../distro.json";
import * as auth from "./auth";
import { DISTROS, DOH, KERNEL, TCP } from "./config";
import * as activity from "./activity";
import * as net from "./net";

import type { Hosted } from "@cryosleep/bridge";
import type { Client, Host } from "@cryosleep/intercom";
import type { Manifest, Pod } from "@cryosleep/pod";
import type { KernelInstance, NetDevice } from "unkernel";
import type { Activity } from "./activity";

export type Local = {
	vm: Hosted;
	host: Host;
	client: Client;
};

/**
 * The distro this site boots, as a pod records it.
 *
 * @example
 * 	pod.create(snapshot, { distro: machine.distro() });
 */
export function distro(): Manifest.Distro {
	return {
		name: image.name,
		url: new URL(image.path, location.origin).href,
		sha256: image.sha256,
		size: image.size,
	};
}

/** The first file a curious visitor reads, wrapped for a narrow terminal. */
const README = `cryosleep: a real Linux machine,
running in this browser tab.

Try:
  uname -a       what it runs
  ls /           look around
  vi notes.txt   make something

The bar above the terminal:
  Share    freeze a copy as a link
  Invite   let others use these
           terminals with you
  Move     stop it here, and go on
           wherever you open the link

Network: on when you are signed in
(git, apk and curl on ports 22, 80
and 443), off when you are not.

Closing or reloading the tab ends
the machine, unless you froze or
moved it first.
`;

/** A machine and what its network does, when it has one. */
export type Booted = { vm: KernelInstance; activity: Activity | undefined };

/**
 * A network device whose traffic goes through the Wisp server, on or off as
 * `allowed` says and switchable while the machine runs. Turning it off cuts
 * open connections. 10.0.2.2 reaches the server's own loopback, which only a
 * local development server allows.
 *
 * @example
 * 	let { device, activity } = machine.network(false);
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
 * Boots Alpine in this tab, with a network that is on when signed in. Signed
 * out, it has none.
 *
 * @example
 * 	let { vm, activity } = await machine.boot((stage) => setStatus(stage));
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
	await vm.exec("sh", ["-c", "cat > ~/README"], { input: README });
	return { vm, activity: link?.activity };
}

/**
 * Resumes a pod in this tab, reading its distro from this site: a pod never
 * fetches the URL it recorded. Pass `kernel` to compile it while the pod
 * downloads.
 *
 * @example
 * 	let vm = await machine.resume(p);
 */
export async function resume(
	p: Pod,
	options: { net?: NetDevice; kernel?: Promise<WebAssembly.Module> } = {},
): Promise<KernelInstance> {
	let name = p.manifest.distro?.name;
	if (name !== undefined && !DISTROS.some((d) => d === name))
		throw new Error(`This machine runs ${name}, which this site cannot thaw.`);
	return shuttle.resume(p, {
		kernel: await (options.kernel ??
			WebAssembly.compileStreaming(fetch(KERNEL))),
		distro: name ? `/distros/${name}.erofs` : undefined,
		net: options.net,
	});
}

/**
 * Shares `vm`'s terminals with this tab itself, the same way remote viewers see
 * them. Crew see this tab as `name`: the signed-in login, else "host".
 *
 * @example
 * 	let local = await machine.attach(vm);
 */
export async function attach(
	vm: Hosted,
	options: { host?: Host; name?: string } = {},
): Promise<Local> {
	let { host = intercom.host(vm), name = auth.user()?.login ?? "host" } =
		options;
	let [a, b] = intercom.pair();
	host.join(a);
	return { vm, host, client: await intercom.client(b, { name }) };
}

/** A machine running in this tab, with its terminals and what its network does. */
export type Live = { local: Local; booted: Booted };

/**
 * Resumes a pod in this tab and takes over its terminals. A pod frozen with a
 * network card gets one here, on when `network` says so (it counts against the
 * signed-in user's quota).
 *
 * @example
 * 	let live = await machine.thaw(await pod.open(data, key), {
 * 		network: false,
 * 	});
 */
export async function thaw(
	p: Pod,
	options: { network?: boolean; kernel?: Promise<WebAssembly.Module> } = {},
): Promise<Live> {
	let link =
		p.snapshot.devices?.network !== undefined
			? network(options.network ?? false)
			: undefined;
	let vm = await resume(p, { kernel: options.kernel, net: link?.device });
	let local = await attach(vm);
	await local.host.adopt(p.manifest.sessions);
	return { local, booted: { vm, activity: link?.activity } };
}

/**
 * Resumes, in this tab, a pod kept from a move or a hand-off: a second copy of
 * the machine as it was when it left.
 *
 * @example
 * 	let live = await machine.reopen({ data, key }, { network: false });
 */
export async function reopen(
	kept: { data: Blob; key: string },
	options: { network?: boolean } = {},
): Promise<Live> {
	return thaw(await pod.open(kept.data, kept.key), options);
}
