import { isKey } from "@cryosleep/pod/key";

import type { Pod, Public } from "@cryosleep/pod";

const API = "https://api.cryosleep.dev";
const WEB = "https://cryosleep.dev";
const ATTEMPTS = 3;

export type Options = {
	/** @default "https://api.cryosleep.dev" */
	api?: string;
	/** @default "https://cryosleep.dev" */
	web?: string;
	/**
	 * A bearer token (user access or GitHub OIDC), or a function that returns a
	 * fresh one.
	 */
	token?: string | (() => Promise<string>);
	/** A Turnstile response, for anonymous uploads. */
	turnstile?: string;
	/** Parts uploaded at once. @default 3 */
	concurrency?: number;
	/** Called with bytes sent so far and the total. */
	progress?: (sent: number, total: number) => void;
	fetch?: typeof fetch;
};

export type Shared = {
	id: string;
	key: string;
	/**
	 * The link to open it: the key rides in the fragment, which never reaches a
	 * server.
	 */
	url: string;
	expires: string;
	size: number;
};

export type Info = {
	id: string;
	size: number;
	created: string;
	expires: string;
	public: Public;
};

type Created = {
	id: string;
	partSize: number;
	parts: number;
	upload: string;
	expires: string;
};

async function headers(
	options: Options,
	extra: Record<string, string> = {},
): Promise<Record<string, string>> {
	let out: Record<string, string> = { ...extra };
	let token =
		typeof options.token === "function" ? await options.token() : options.token;
	if (token) out.authorization = `Bearer ${token}`;
	if (options.turnstile) out["cf-turnstile-response"] = options.turnstile;
	return out;
}

/**
 * An error the cryosleep API answered with: its HTTP `status`, and the `code`
 * and details it sent, such as `limit`, `resets` and `signIn` for a daily
 * limit.
 */
export type ApiError = Error & {
	status: number;
	code: string | undefined;
	details: Record<string, unknown>;
};

async function check(res: Response): Promise<Response> {
	if (res.ok) return res;
	let body: unknown = await res.json().catch(() => undefined);
	let details =
		typeof body === "object" && body !== null && !Array.isArray(body)
			? (body as Record<string, unknown>)
			: {};
	let message =
		typeof details.error === "string" ? details.error : res.statusText;
	let error: ApiError = Object.assign(new Error(message), {
		status: res.status,
		code: typeof details.code === "string" ? details.code : undefined,
		details,
	});
	throw error;
}

async function retry<T>(fn: () => Promise<T>): Promise<T> {
	for (let attempt = 1; ; attempt++) {
		try {
			return await fn();
		} catch (err) {
			let status =
				typeof err === "object" && err !== null && "status" in err
					? Number(err.status)
					: 0;
			if (attempt >= ATTEMPTS || (status >= 400 && status < 500)) throw err;
			await new Promise((r) => setTimeout(r, 250 * 2 ** attempt));
		}
	}
}

/**
 * Uploads an already sealed pod and returns its link.
 *
 * @example
 * 	let link = await blackbox.upload(blob, sealed.key, sealed.public, {
 * 		token,
 * 	});
 */
export async function upload(
	data: Blob,
	key: string,
	info: Public,
	options: Options = {},
): Promise<Shared> {
	let { api = API, web = WEB, concurrency = 3, progress } = options;
	let go = options.fetch ?? fetch;
	let created: Created = await (
		await check(
			await go(`${api}/api/pods`, {
				method: "POST",
				body: JSON.stringify({ size: data.size, public: info }),
				headers: await headers(options, { "content-type": "application/json" }),
			}),
		)
	).json();
	let auth = { authorization: `Bearer ${created.upload}` };
	let etags: { n: number; etag: string }[] = [];
	let sent = 0;
	let queue = Array.from({ length: created.parts }, (_, i) => i + 1);
	let worker = async () => {
		for (let n = queue.shift(); n !== undefined; n = queue.shift()) {
			let part = data.slice((n - 1) * created.partSize, n * created.partSize);
			let res = await retry(async () =>
				check(
					await go(`${api}/api/pods/${created.id}/parts/${n}`, {
						method: "PUT",
						body: part,
						headers: { ...auth, "content-length": String(part.size) },
					}),
				),
			);
			let done: { n: number; etag: string } = await res.json();
			etags.push(done);
			sent += part.size;
			progress?.(sent, data.size);
		}
	};
	try {
		await Promise.all(
			Array.from({ length: Math.min(concurrency, created.parts) }, worker),
		);
	} catch (err) {
		await go(`${api}/api/pods/${created.id}/upload`, {
			method: "DELETE",
			headers: auth,
		}).catch(() => {});
		throw err;
	}
	etags.sort((a, b) => a.n - b.n);
	await check(
		await go(`${api}/api/pods/${created.id}/complete`, {
			method: "POST",
			body: JSON.stringify({ parts: etags }),
			headers: { ...auth, "content-type": "application/json" },
		}),
	);
	return {
		id: created.id,
		key,
		url: `${web}/b/${created.id}#${key}`,
		expires: created.expires,
		size: data.size,
	};
}

/**
 * A shared pod, with the sealed bytes that went up: `pod.open(data, key)` opens
 * them again without a download.
 */
export type Kept = Shared & { data: Blob };

/**
 * Seals and uploads a pod in one step.
 *
 * @example
 * 	let { url, data, key } = await blackbox.share(p, { token });
 */
export async function share(p: Pod, options: Options = {}): Promise<Kept> {
	let pod = await import("@cryosleep/pod");
	let sealed = await pod.seal(p);
	let data = await new Response(sealed.stream).blob();
	return { ...(await upload(data, sealed.key, sealed.public, options)), data };
}

/**
 * The id and key in a blackbox link, or `undefined` when it is not one.
 *
 * @example
 * 	blackbox.parse("https://cryosleep.dev/b/abc...#AGE-SECRET-KEY-1...");
 */
export function parse(link: string): { id: string; key: string } | undefined {
	try {
		var url = new URL(link);
	} catch {
		return;
	}
	let id = /^\/b\/([A-Za-z0-9_-]{22})$/.exec(url.pathname)?.[1];
	let key = decodeURIComponent(url.hash.slice(1));
	if (!id || !isKey(key)) return;
	return { id, key };
}

/**
 * What the server knows about a pod: size, dates, and its public description.
 *
 * @example
 * 	let info = await blackbox.info(id);
 */
export async function info(id: string, options: Options = {}): Promise<Info> {
	let go = options.fetch ?? fetch;
	return (await check(await go(`${options.api ?? API}/api/pods/${id}`))).json();
}

async function resume(
	go: typeof fetch,
	url: string,
	from: number,
	etag: string,
): Promise<ReadableStreamDefaultReader<Uint8Array>> {
	let res = await check(
		await go(url, { headers: { range: `bytes=${from}-`, "if-match": etag } }),
	);
	let range = res.headers.get("content-range") ?? "";
	if (
		res.status !== 206 ||
		res.headers.get("etag") !== etag ||
		!range.startsWith(`bytes ${from}-`) ||
		!res.body
	)
		throw new Error("The server did not resume the download");
	return res.body.getReader();
}

async function download(
	go: typeof fetch,
	url: string,
	progress: Options["progress"],
): Promise<ReadableStream<Uint8Array>> {
	let first = await check(await go(url));
	if (!first.body) throw new Error("The pod has no data");
	let total = Number(first.headers.get("content-length")) || 0;
	let etag = first.headers.get("etag");
	let reader: ReadableStreamDefaultReader<Uint8Array> = first.body.getReader();
	let seen = 0;
	let failures = 0;
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			for (;;) {
				try {
					var r = await reader.read();
				} catch (err) {
					if (!etag || ++failures > ATTEMPTS) throw err;
					let at = seen;
					let tag = etag;
					reader = await retry(() => resume(go, url, at, tag));
					continue;
				}
				if (r.done) {
					if (total && seen !== total)
						throw new Error(`Got ${seen} of ${total} bytes`);
					return controller.close();
				}
				failures = 0;
				seen += r.value.length;
				progress?.(seen, total);
				return controller.enqueue(r.value);
			}
		},
		cancel: (reason) => reader.cancel(reason),
	});
}

/**
 * Downloads and opens a pod from its link. A download that breaks off picks up
 * where it stopped.
 *
 * @example
 * 	let p = await blackbox.open(location.href);
 * 	let vm = await createKernel({ restore: p.snapshot });
 */
export async function open(link: string, options: Options = {}): Promise<Pod> {
	let parsed = parse(link);
	if (!parsed) throw new Error("Not a cryosleep link");
	return load(
		`${options.api ?? API}/api/pods/${parsed.id}/data`,
		parsed.key,
		options,
	);
}

/**
 * Downloads a sealed pod from any URL and opens it with `key`. A download that
 * breaks off picks up where it stopped.
 *
 * @example
 * 	let p = await blackbox.load("https://cryosleep.dev/demos/pod.pod", key);
 */
export async function load(
	url: string,
	key: string,
	options: Pick<Options, "fetch" | "progress"> = {},
): Promise<Pod> {
	let stream = await download(options.fetch ?? fetch, url, options.progress);
	let pod = await import("@cryosleep/pod");
	return pod.open(stream, key);
}

/**
 * Deletes a pod you own.
 *
 * @example
 * 	await blackbox.remove(id, { token });
 */
export async function remove(id: string, options: Options = {}): Promise<void> {
	let go = options.fetch ?? fetch;
	await check(
		await go(`${options.api ?? API}/api/pods/${id}`, {
			method: "DELETE",
			headers: await headers(options),
		}),
	);
}
