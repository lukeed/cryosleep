import * as age from "age-encryption";
import { decodeSnapshot, encodeSnapshot } from "unkernel";
import meta from "unkernel/package.json" with { type: "json" };

import { isKey } from "./key";

import type { KernelSnapshot } from "unkernel";

export { isKey } from "./key";

export const FORMAT = 1;
const MAGIC = new TextEncoder().encode("CRYOPOD1");
const CHUNK = 1 << 20;

export type Manifest = {
	format: typeof FORMAT;
	created: string;
	title: string | undefined;
	kernel: Manifest.Kernel;
	/** The read-only root image; `undefined` for unkernel's base shell. */
	distro: Manifest.Distro | undefined;
	/** Guest memory in MiB. */
	memory: number;
	cpus: number;
	/**
	 * Detachable terminal sessions to attach to after a restore. Defaults to the
	 * ones the snapshot lists.
	 */
	sessions: string[];
};

export namespace Manifest {
	export type Kernel = {
		unkernel: string;
		fingerprint: string;
	};

	export type Distro = {
		name: string;
		url: string;
		sha256: string;
		size: number;
	};
}

export type Pod = {
	manifest: Manifest;
	snapshot: KernelSnapshot;
};

/** What a server may know about a pod without its key. */
export type Public = {
	format: typeof FORMAT;
	kernel: string;
	distro: string | undefined;
	memory: number;
	cpus: number;
};

export type Sealed = {
	/** The encrypted pod. */
	stream: ReadableStream<Uint8Array>;
	key: string;
	public: Public;
};

export type Options = {
	title?: string;
	distro?: Manifest.Distro;
	sessions?: string[];
	/**
	 * The unkernel version whose kernel took the snapshot, when it is not the one
	 * this package runs with (an older build kept to restore older pods).
	 */
	unkernel?: string;
};

/**
 * A new pod key: an age identity, safe to put in a URL fragment.
 *
 * @example
 * 	let k = await pod.key(); // "AGE-SECRET-KEY-1..."
 */
export function key(): Promise<string> {
	return age.generateIdentity();
}

/**
 * A pod for `snapshot`, with the running unkernel version and the given distro
 * and sessions.
 *
 * @example
 * 	let p = pod.create(await vm.snapshot(), { distro, sessions: [pty.sessionId] });
 */
export function create(snapshot: KernelSnapshot, options: Options = {}): Pod {
	return {
		manifest: {
			format: FORMAT,
			created: new Date().toISOString(),
			title: options.title,
			kernel: {
				unkernel: options.unkernel ?? meta.version,
				fingerprint: snapshot.fingerprint,
			},
			distro: options.distro,
			memory: Math.round(snapshot.memory.byteLength / 1048576),
			cpus: snapshot.cpus ?? 1,
			sessions: options.sessions ?? snapshot.ttys?.map((t) => t.id) ?? [],
		},
		snapshot,
	};
}

type Transform = {
	readable: ReadableStream<Uint8Array<ArrayBuffer>>;
	writable: WritableStream<BufferSource>;
};

function owned(chunk: Uint8Array): Uint8Array<ArrayBuffer> {
	return isPlain(chunk) ? chunk : chunk.slice();
}

function isPlain(chunk: Uint8Array): chunk is Uint8Array<ArrayBuffer> {
	return chunk.buffer instanceof ArrayBuffer;
}

function through(
	source: ReadableStream<Uint8Array>,
	transform: Transform,
): ReadableStream<Uint8Array> {
	let writer = transform.writable.getWriter();
	let reader = source.getReader();
	let pump = async () => {
		try {
			for (let r = await reader.read(); !r.done; r = await reader.read())
				await writer.write(owned(r.value));
			await writer.close();
		} catch (err) {
			await writer.abort(err);
		}
	};
	void pump();
	return transform.readable;
}

async function sha256(text: string): Promise<string> {
	let digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(text),
	);
	return Array.from(new Uint8Array(digest), (b) =>
		b.toString(16).padStart(2, "0"),
	).join("");
}

/**
 * The metadata a server may see: a hash of the kernel build, the distro name,
 * memory and CPUs.
 *
 * @example
 * 	await pod.describe(p.manifest);
 */
export async function describe(manifest: Manifest): Promise<Public> {
	return {
		format: manifest.format,
		kernel: (await sha256(manifest.kernel.fingerprint)).slice(0, 16),
		distro: manifest.distro?.name,
		memory: manifest.memory,
		cpus: manifest.cpus,
	};
}

function container(p: Pod): ReadableStream<Uint8Array> {
	let manifest = new TextEncoder().encode(JSON.stringify(p.manifest));
	let length = new Uint8Array(4);
	new DataView(length.buffer).setUint32(0, manifest.length, true);
	let body = encodeSnapshot(p.snapshot);
	let head = [MAGIC, length, manifest];
	let offset = 0;
	return new ReadableStream({
		pull(controller) {
			let next = head.shift();
			if (next) return controller.enqueue(next);
			if (offset >= body.length) return controller.close();
			controller.enqueue(body.subarray(offset, offset + CHUNK));
			offset += CHUNK;
		},
	});
}

/**
 * Compresses and encrypts a pod. Without `secret`, a new key is made.
 *
 * @example
 * 	let { stream, key } = await pod.seal(p);
 */
export async function seal(p: Pod, secret?: string): Promise<Sealed> {
	let identity = secret ?? (await key());
	if (!isKey(identity)) throw new Error("Invalid pod key");
	let encrypter = new age.Encrypter();
	encrypter.addRecipient(await age.identityToRecipient(identity));
	let zipped = through(container(p), new CompressionStream("gzip"));
	let stream = await encrypter.encrypt(zipped);
	return { stream, key: identity, public: await describe(p.manifest) };
}

async function bytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

function isManifest(value: unknown): value is Manifest {
	if (typeof value !== "object" || value === null) return false;
	let v = value as Record<string, unknown>;
	let kernel = v.kernel as Record<string, unknown> | undefined;
	let distro = v.distro as Record<string, unknown> | undefined;
	return (
		v.format === FORMAT &&
		typeof v.created === "string" &&
		(v.title === undefined || typeof v.title === "string") &&
		typeof kernel === "object" &&
		kernel !== null &&
		typeof kernel.unkernel === "string" &&
		typeof kernel.fingerprint === "string" &&
		(distro === undefined ||
			(typeof distro === "object" &&
				distro !== null &&
				typeof distro.name === "string" &&
				typeof distro.url === "string" &&
				typeof distro.sha256 === "string" &&
				typeof distro.size === "number")) &&
		typeof v.memory === "number" &&
		typeof v.cpus === "number" &&
		Array.isArray(v.sessions) &&
		v.sessions.every((s) => typeof s === "string")
	);
}

/**
 * Decrypts and reads a pod. Rejects a wrong key, a damaged file, or another
 * format.
 *
 * @example
 * 	let p = await pod.open(response.body, key);
 */
export async function open(
	input: ReadableStream<Uint8Array> | Uint8Array | Blob,
	secret: string,
): Promise<Pod> {
	if (!isKey(secret)) throw new Error("Invalid pod key");
	let source =
		input instanceof Uint8Array
			? new Blob([owned(input)]).stream()
			: input instanceof Blob
				? input.stream()
				: input;
	let decrypter = new age.Decrypter();
	decrypter.addIdentity(secret);
	let plain = await decrypter.decrypt(source);
	let data = await bytes(through(plain, new DecompressionStream("gzip")));

	if (data.length < 12 || MAGIC.some((b, i) => data[i] !== b))
		throw new Error("Not a cryosleep pod");
	let length = new DataView(data.buffer, data.byteOffset + 8, 4).getUint32(
		0,
		true,
	);
	if (12 + length > data.length)
		throw new Error("Damaged pod: manifest is cut short");
	let manifest: unknown = JSON.parse(
		new TextDecoder().decode(data.subarray(12, 12 + length)),
	);
	if (!isManifest(manifest)) throw new Error("Unsupported pod manifest");
	return { manifest, snapshot: decodeSnapshot(data.subarray(12 + length)) };
}

/**
 * Why `manifest` cannot resume with unkernel `version` (default: the one this
 * package runs with), or `undefined` when it can. The kernel itself checks the
 * exact build at restore.
 *
 * @example
 * 	let why = pod.mismatch(p.manifest);
 */
export function mismatch(
	manifest: Manifest,
	version: string = meta.version,
): string | undefined {
	if (manifest.kernel.unkernel !== version)
		return `made with unkernel ${manifest.kernel.unkernel}, this is ${version}`;
}
