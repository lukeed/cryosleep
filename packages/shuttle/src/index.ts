import * as blackbox from "@cryosleep/blackbox";
import * as pod from "@cryosleep/pod";
import { createKernel } from "unkernel";

import type { Options as ShareOptions, Shared } from "@cryosleep/blackbox";
import type { Channel } from "@cryosleep/intercom";
import type { Manifest, Pod } from "@cryosleep/pod";
import type {
	CreateKernelOptions,
	KernelInstance,
	KernelSnapshot,
	NetBackend,
	SnapshotOptions,
} from "unkernel";

const CHUNK = 64 * 1024;
const META = 1;
const DATA = 2;
const END = 3;

/** What `suspend` needs: unkernel's KernelInstance or WorkerKernel. */
export type Machine = {
	snapshot(options?: SnapshotOptions): Promise<KernelSnapshot>;
};

export type SuspendOptions = {
	title?: string;
	/** The distro the machine booted, recorded so the pod can find it again. */
	distro?: Manifest.Distro;
	/** Keep the machine running after the snapshot. @default false */
	keep?: boolean;
};

export type ResumeOptions = Omit<CreateKernelOptions, "restore" | "distro"> & {
	/** Where to read the distro image here, when not at the URL the pod recorded (eg a cached file). */
	distro?: string;
};

/**
 * Freezes a machine into a pod. A snapshot is retried while terminal data is still in flight.
 * @example let p = await shuttle.suspend(vm, { distro });
 */
export async function suspend(
	vm: Machine,
	options: SuspendOptions = {},
): Promise<Pod> {
	let snapshot: KernelSnapshot | undefined;
	for (let attempt = 0; !snapshot; attempt++) {
		try {
			snapshot = await vm.snapshot({ stop: !options.keep, dropCaches: true });
		} catch (err) {
			if (attempt >= 40 || !/in flight/.test(String(err))) throw err;
			await new Promise((r) => setTimeout(r, 50));
		}
	}
	return pod.create(snapshot, { title: options.title, distro: options.distro });
}

/** A network that refuses everything: for restoring a machine that had a network card where there is none to give it. */
export const offline: NetBackend = {
	connect(_, ev) {
		setTimeout(
			() =>
				ev.onClose(
					Object.assign(new Error("offline"), { code: "ECONNREFUSED" }),
				),
			0,
		);
		return {
			write() {},
			end() {},
			destroy() {},
			pause() {},
			resume() {},
			buffered: 0,
		};
	},
	async lookup() {
		throw Object.assign(new Error("offline"), { code: "ENOTFOUND" });
	},
};

/**
 * Starts a machine from a pod, where it left off. A pod frozen with a network card gets the `offline` network unless you pass one. Attach to `pod.manifest.sessions` (eg with an intercom host) to get the terminals back.
 * @example let vm = await shuttle.resume(p); await host.adopt(p.manifest.sessions);
 */
export async function resume(
	p: Pod,
	options: ResumeOptions = {},
): Promise<KernelInstance> {
	let why = pod.mismatch(p.manifest);
	if (why) throw new Error(`This pod cannot resume here: ${why}`);
	let { distro, ...rest } = options;
	let source = distro ?? p.manifest.distro?.url;
	let needsNet =
		p.snapshot.devices?.network !== undefined && rest.net === undefined;
	return createKernel({
		...rest,
		...(needsNet ? { net: offline } : {}),
		...(source ? { distro: source } : {}),
		restore: p.snapshot,
	});
}

/**
 * Freezes a machine and uploads it as a blackbox link.
 * @example let { url } = await shuttle.send(vm, { token });
 */
export async function send(
	vm: Machine,
	options: SuspendOptions & ShareOptions = {},
): Promise<Shared> {
	return blackbox.share(await suspend(vm, options), options);
}

/**
 * Opens a blackbox link and resumes the machine in it.
 * @example let { vm, pod } = await shuttle.receive(link);
 */
export async function receive(
	link: string,
	options: ShareOptions & ResumeOptions = {},
): Promise<{ vm: KernelInstance; pod: Pod }> {
	let {
		api,
		web,
		token,
		turnstile,
		concurrency,
		progress,
		fetch,
		...resumeOptions
	} = options;
	let p = await blackbox.open(link, {
		api,
		web,
		token,
		turnstile,
		concurrency,
		progress,
		fetch,
	});
	return { vm: await resume(p, resumeOptions), pod: p };
}

function frame(kind: number, body: Uint8Array): Uint8Array {
	let out = new Uint8Array(1 + body.length);
	out[0] = kind;
	out.set(body, 1);
	return out;
}

export type TransferOptions = {
	/** The largest pod `accept` takes, in bytes. @default 1 GiB */
	max?: number;
	/** A pod key both sides know (eg the bridge room secret). Without it, a fresh key travels with the pod: only safe on a direct, encrypted channel. */
	key?: string;
	progress?: (bytes: number, total: number) => void;
};

/**
 * Sends a pod over a channel (eg a WebRTC data channel), in 64 KiB chunks.
 * @example await shuttle.transmit(p, channel, { key: roomSecret });
 */
export async function transmit(
	p: Pod,
	channel: Channel,
	options: TransferOptions = {},
): Promise<void> {
	let sealed = await pod.seal(p, options.key);
	let data = new Uint8Array(await new Response(sealed.stream).arrayBuffer());
	let meta = options.key
		? { size: data.length }
		: { size: data.length, key: sealed.key };
	channel.send(frame(META, new TextEncoder().encode(JSON.stringify(meta))));
	for (let at = 0; at < data.length; at += CHUNK) {
		channel.send(frame(DATA, data.subarray(at, at + CHUNK)));
		options.progress?.(Math.min(at + CHUNK, data.length), data.length);
	}
	channel.send(frame(END, new Uint8Array(0)));
}

function header(
	body: Uint8Array,
): { size: number; key: string | undefined } | undefined {
	try {
		var value: unknown = JSON.parse(new TextDecoder().decode(body));
	} catch {
		return;
	}
	if (
		typeof value !== "object" ||
		value === null ||
		!("size" in value) ||
		typeof value.size !== "number"
	)
		return;
	let key =
		"key" in value && typeof value.key === "string" ? value.key : undefined;
	return { size: value.size, key };
}

/**
 * Receives one pod sent with `transmit`, using the shared key when given.
 * @example let p = await shuttle.accept(channel, { key: roomSecret });
 */
export function accept(
	channel: Channel,
	options: TransferOptions = {},
): Promise<Pod> {
	let { promise, resolve, reject } = Promise.withResolvers<Pod>();
	let meta: { size: number; key: string | undefined } | undefined;
	let parts: Uint8Array<ArrayBuffer>[] = [];
	let got = 0;
	channel.receive((message) => {
		let kind = message[0];
		let body = message.subarray(1);
		if (kind === META) {
			meta = header(body);
			if (!meta) return reject(new Error("Bad pod header"));
			if (meta.size > (options.max ?? 2 ** 30))
				return reject(
					new Error(`The pod is ${meta.size} bytes, over the limit`),
				);
			parts = [];
			got = 0;
		} else if (kind === DATA && meta) {
			parts.push(body.slice());
			got += body.length;
			if (got > meta.size)
				return reject(new Error("The pod is larger than announced"));
			options.progress?.(got, meta.size);
		} else if (kind === END && meta) {
			let key = options.key ?? meta.key;
			if (got !== meta.size)
				return reject(new Error(`Got ${got} of ${meta.size} bytes`));
			if (!key) return reject(new Error("No key for this pod"));
			pod.open(new Blob(parts), key).then(resolve, reject);
		}
	});
	void channel.closed.then(() =>
		reject(new Error("The channel closed before the pod arrived")),
	);
	return promise;
}
