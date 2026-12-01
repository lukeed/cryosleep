import * as blackbox from "@cryosleep/blackbox";
import * as pod from "@cryosleep/pod";
import { createKernel } from "unkernel";

import type { Kept, Options as ShareOptions } from "@cryosleep/blackbox";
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
/**
 * How long making the pod may take while a hold waits on it, in ms of awake
 * time.
 */
const HOLD_COMMIT_MS = 60_000;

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
	/**
	 * Decides, with the machine paused at the snapshot and the pod made, whether
	 * it stops there or goes on. Nothing runs in the guest until it settles, so a
	 * machine that goes on never ran past the pod.
	 */
	hold?: (p: Pod) => Promise<"stop" | "continue">;
	/**
	 * The unkernel version the machine runs, when it is an older build kept to
	 * restore older pods.
	 */
	unkernel?: string;
};

/** An unkernel build to restore with: its version and its `createKernel`. */
export type Engine = {
	version: string;
	createKernel: typeof createKernel;
};

export type ResumeOptions = Omit<CreateKernelOptions, "restore" | "distro"> & {
	/**
	 * Where to read the distro image here, when not at the URL the pod recorded
	 * (eg a cached file).
	 */
	distro?: string;
	/**
	 * The build to restore with, when the pod came from an older one. Default:
	 * the unkernel this package runs with.
	 */
	engine?: Engine;
};

/**
 * Freezes a machine into a pod. A snapshot is retried while terminal data is
 * still in flight.
 *
 * @example
 * 	let p = await shuttle.suspend(vm, { distro });
 */
export async function suspend(
	vm: Machine,
	options: SuspendOptions = {},
): Promise<Pod> {
	let made = (s: KernelSnapshot) =>
		pod.create(s, {
			title: options.title,
			distro: options.distro,
			unkernel: options.unkernel,
		});
	let { hold } = options;
	let held: Pod | undefined;
	let snap = (): Promise<KernelSnapshot> =>
		hold
			? vm.snapshot({
					commit: (s) => void (held = made(s)),
					commitTimeoutMs: HOLD_COMMIT_MS,
					hold: () => hold(held!),
				})
			: vm.snapshot({ stop: !options.keep, dropCaches: true });
	for (let attempt = 0; ; attempt++) {
		try {
			let snapshot = await snap();
			return held ?? made(snapshot);
		} catch (err) {
			if (attempt >= 40 || !/in flight/.test(String(err))) throw err;
			await new Promise((r) => setTimeout(r, 50));
		}
	}
}

/**
 * A network that refuses everything: for restoring a machine that had a network
 * card where there is none to give it.
 */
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
 * Starts a machine from a pod, where it left off. A pod frozen with a network
 * card gets the `offline` network unless you pass one. Attach to
 * `pod.manifest.sessions` (eg with an intercom host) to get the terminals
 * back.
 *
 * @example
 * 	let vm = await shuttle.resume(p);
 * 	await host.adopt(p.manifest.sessions);
 */
export async function resume(
	p: Pod,
	options: ResumeOptions = {},
): Promise<KernelInstance> {
	let { distro, engine, ...rest } = options;
	let why = pod.mismatch(p.manifest, engine?.version);
	if (why) throw new Error(`This pod cannot resume here: ${why}`);
	let source = distro ?? p.manifest.distro?.url;
	let needsNet =
		p.snapshot.devices?.network !== undefined && rest.net === undefined;
	return (engine?.createKernel ?? createKernel)({
		...rest,
		...(needsNet ? { net: offline } : {}),
		...(source ? { distro: source } : {}),
		restore: p.snapshot,
	});
}

/**
 * Freezes a machine and uploads it as a blackbox link. The sealed pod comes
 * back too, so the machine can resume here as well.
 *
 * @example
 * 	let { url, data, key } = await shuttle.send(vm, { token });
 */
export async function send(
	vm: Machine,
	options: SuspendOptions & ShareOptions = {},
): Promise<Kept> {
	return blackbox.share(await suspend(vm, options), options);
}

/**
 * Opens a blackbox link and resumes the machine in it.
 *
 * @example
 * 	let { vm, pod } = await shuttle.receive(link);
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
	/**
	 * A pod key both sides know (eg the bridge room secret). Without it, a fresh
	 * key travels with the pod: only safe on a direct, encrypted channel.
	 */
	key?: string;
	progress?: (bytes: number, total: number) => void;
};

/**
 * Sends a pod over a channel (eg a WebRTC data channel), in 64 KiB chunks, no
 * faster than the channel drains. Returns the sealed pod it sent.
 *
 * @example
 * 	await shuttle.transmit(p, channel, { key: roomSecret });
 */
export async function transmit(
	p: Pod,
	channel: Channel,
	options: TransferOptions = {},
): Promise<Blob> {
	let sealed = await pod.seal(p, options.key);
	let blob = await new Response(sealed.stream).blob();
	let meta = options.key
		? { size: blob.size }
		: { size: blob.size, key: sealed.key };
	channel.send(frame(META, new TextEncoder().encode(JSON.stringify(meta))));
	for (let at = 0; at < blob.size; at += CHUNK) {
		await channel.drain?.();
		let part = new Uint8Array(await blob.slice(at, at + CHUNK).arrayBuffer());
		channel.send(frame(DATA, part));
		options.progress?.(Math.min(at + CHUNK, blob.size), blob.size);
	}
	channel.send(frame(END, new Uint8Array(0)));
	return blob;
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
 * Receives one pod sent with `transmit`, using the shared key when given. It
 * decrypts while the pod arrives.
 *
 * @example
 * 	let p = await shuttle.accept(channel, { key: roomSecret });
 */
export function accept(
	channel: Channel,
	options: TransferOptions = {},
): Promise<Pod> {
	let { promise, resolve, reject } = Promise.withResolvers<Pod>();
	let incoming: ReadableStreamDefaultController<Uint8Array> | undefined;
	let size = 0;
	let got = 0;
	let fail = (err: Error) => {
		incoming?.error(err);
		incoming = undefined;
		reject(err);
	};
	channel.receive((message) => {
		let kind = message[0];
		let body = message.subarray(1);
		if (kind === META) {
			let meta = header(body);
			if (!meta) return fail(new Error("Bad pod header"));
			if (meta.size > (options.max ?? 2 ** 30))
				return fail(new Error(`The pod is ${meta.size} bytes, over the limit`));
			let key = options.key ?? meta.key;
			if (!key) return fail(new Error("No key for this pod"));
			if (incoming)
				return fail(new Error("A second pod began before the first ended"));
			size = meta.size;
			got = 0;
			let stream = new ReadableStream<Uint8Array>({
				start: (controller) => void (incoming = controller),
			});
			pod.open(stream, key).then(resolve, reject);
		} else if (kind === DATA && incoming) {
			got += body.length;
			if (got > size)
				return fail(new Error("The pod is larger than announced"));
			incoming.enqueue(body);
			options.progress?.(got, size);
		} else if (kind === END && incoming) {
			if (got !== size) return fail(new Error(`Got ${got} of ${size} bytes`));
			incoming.close();
			incoming = undefined;
		}
	});
	void channel.closed.then(() =>
		fail(new Error("The channel closed before the pod arrived")),
	);
	return promise;
}
