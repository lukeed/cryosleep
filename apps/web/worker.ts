import { crowne } from "crowne/server";

type Env = {
	ASSETS: Fetcher;
	DISTROS: R2Bucket;
	/** Crowne site id; analytics events are dropped without it. */
	CROWNE_SITE?: string;
	/** Crowne key with the events:write scope. */
	CROWNE_KEY?: string;
};

/** The first-party path the app sends analytics events to. */
const EVENTS = "/e";
const MAX_EVENTS_BODY = 64 * 1024;

/**
 * A URL without its fragment (a pod's key lives there) and with pod ids hidden,
 * so analytics never sees either.
 */
function scrub(value: unknown): unknown {
	if (typeof value !== "string") return value;
	try {
		var url = new URL(value);
	} catch {
		return value.replace(/#.*$/, "");
	}
	url.hash = "";
	url.pathname = url.pathname.replace(/^\/b\/[^/]+/, "/b/:id");
	return url.href;
}

/**
 * The events request with every page and referrer URL scrubbed, or undefined
 * when it is not a list of events.
 */
async function scrubbed(request: Request): Promise<Request | undefined> {
	let text = await request.text();
	if (text.length > MAX_EVENTS_BODY) return;
	try {
		var events: unknown = JSON.parse(text);
	} catch {
		return;
	}
	if (!Array.isArray(events)) return;
	let clean = events.map((e: unknown) =>
		typeof e === "object" && e !== null && !Array.isArray(e)
			? Object.fromEntries(
					Object.entries(e).map(([k, v]) => [
						k,
						k === "u" || k === "r" ? scrub(v) : v,
					]),
				)
			: e,
	);
	return new Request(request, { body: JSON.stringify(clean) });
}

/**
 * A distro image, under the unkernel version whose release it came from (or at
 * the top, as before versions), or that release's index of images.
 */
const DISTRO =
	/^\/distros\/((?:\d+\.\d+\.\d+-[\w.-]+\/)?[a-z0-9]+\.(?:erofs|ext4)|\d+\.\d+\.\d+-[\w.-]+\/distros\.json)$/;
/** A demo pod; its name carries a hash of its bytes, so it never changes. */
const DEMO = /^\/demos\/([a-z]+-[0-9a-f]{16}\.pod)$/;
const HOUR = "public, max-age=3600, must-revalidate";
const FOREVER = "public, max-age=31536000, immutable";

type Card = { title: string; description: string; image: string };

/**
 * The link preview for pages people share. A pod link says nothing about the
 * pod: its key never reaches the server.
 */
const CARDS: { pattern: RegExp; card: Card }[] = [
	{
		pattern: /^\/b\/[\w-]+$/,
		card: {
			title: "Someone sent you a machine",
			description: "Restore it in your browser, mid-command.",
			image: "/og/pod.png",
		},
	},
	{
		pattern: /^\/d\/crew$/,
		card: {
			title: "Two seats, one machine",
			description: "Share a running machine's terminals, live, peer to peer.",
			image: "/og/room.png",
		},
	},
	{
		pattern: /^\/d\/[a-z]+$/,
		card: {
			title: "A demo machine, ready to restore",
			description: "It restores in your browser, mid-command. No install.",
			image: "/og/pod.png",
		},
	},
	{
		pattern: /^\/r$/,
		card: {
			title: "You are invited to a machine",
			description: "Use its terminals with everyone on it, live, peer to peer.",
			image: "/og/room.png",
		},
	},
];

/** The app's page with its link preview tags set to `card`. */
async function preview(
	request: Request,
	env: Env,
	card: Card,
): Promise<Response> {
	let page = await env.ASSETS.fetch(new URL("/", request.url));
	let url = new URL(request.url);
	url.hash = "";
	url.search = "";
	let image = new URL(card.image, request.url).href;
	let set = (value: string) => ({
		element: (e: Element) => void e.setAttribute("content", value),
	});
	return new HTMLRewriter()
		.on("title", {
			element: (e) => void e.setInnerContent(`${card.title} · cryosleep`),
		})
		.on('meta[name="description"]', set(card.description))
		.on('meta[property="og:url"]', set(url.href))
		.on(
			'meta[property="og:title"], meta[name="twitter:title"]',
			set(card.title),
		)
		.on(
			'meta[property="og:description"], meta[name="twitter:description"]',
			set(card.description),
		)
		.on('meta[property="og:image"], meta[name="twitter:image"]', set(image))
		.on('meta[property="og:image:alt"]', set(card.title))
		.transform(page);
}

/**
 * `key` from R2, in the range the request asks for, or undefined when it is not
 * there.
 */
async function stored(
	request: Request,
	env: Env,
	key: string,
	cache: string,
): Promise<Response | undefined> {
	let object = await env.DISTROS.get(key, {
		range: request.headers,
		onlyIf: request.headers,
	});
	if (!object) return;
	let headers = new Headers({
		"content-type": key.endsWith(".json")
			? "application/json"
			: "application/octet-stream",
		"accept-ranges": "bytes",
		etag: object.httpEtag,
		"cache-control": cache,
	});
	if (!("body" in object))
		return new Response(null, {
			status: request.headers.has("if-match") ? 412 : 304,
			headers,
		});
	let range = object.range;
	if (range && "offset" in range && request.headers.has("range")) {
		let start = range.offset ?? 0;
		let length = range.length ?? object.size - start;
		headers.set(
			"content-range",
			`bytes ${start}-${start + length - 1}/${object.size}`,
		);
		headers.set("content-length", String(length));
		return new Response(object.body, { status: 206, headers });
	}
	headers.set("content-length", String(object.size));
	return new Response(object.body, { headers });
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		let path = new URL(request.url).pathname;
		if (path === EVENTS) {
			if (request.method !== "POST") return new Response(null, { status: 405 });
			if (!env.CROWNE_SITE || !env.CROWNE_KEY)
				return new Response(null, { status: 204 });
			let clean = await scrubbed(request);
			if (!clean) return new Response(null, { status: 400 });
			return crowne({ key: env.CROWNE_KEY, site: env.CROWNE_SITE }).proxy(
				clean,
			);
		}
		let card = CARDS.find((c) => c.pattern.test(path))?.card;
		if (card && (request.method === "GET" || request.method === "HEAD"))
			return preview(request, env, card);
		if (request.method !== "GET" && request.method !== "HEAD")
			return env.ASSETS.fetch(request);
		let demo = DEMO.exec(path)?.[1];
		if (demo) {
			let found = await stored(request, env, `demos/${demo}`, FOREVER);
			return found ?? new Response("No such demo", { status: 404 });
		}
		let name = DISTRO.exec(path)?.[1];
		if (!name) return env.ASSETS.fetch(request);
		let found = await stored(request, env, name, HOUR);
		if (found) return found;
		let asset = await env.ASSETS.fetch(request);
		let html = asset.headers.get("content-type")?.startsWith("text/html");
		return asset.ok && !html
			? asset
			: new Response("No such distro", { status: 404 });
	},
} satisfies ExportedHandler<Env>;
