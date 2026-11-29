import { crowne } from "crowne/server";

type Env = {
	ASSETS: Fetcher;
	DISTROS: R2Bucket;
	/** crowne site id; analytics events are dropped without it. */
	CROWNE_SITE?: string;
	/** crowne key with the events:write scope. */
	CROWNE_KEY?: string;
};

/** The first-party path the app sends analytics events to. */
const EVENTS = "/e";

const DISTRO = /^\/distros\/([a-z0-9]+\.(?:erofs|ext4))$/;

type Card = { title: string; description: string; image: string };

/** The link preview for pages people share. A pod link says nothing about the pod: its key never reaches the server. */
const CARDS: { pattern: RegExp; card: Card }[] = [
	{
		pattern: /^\/b\/[\w-]+$/,
		card: {
			title: "Someone sent you a machine",
			description: "It thaws in your browser, exactly as it was frozen.",
			image: "/og/pod.png",
		},
	},
	{
		pattern: /^\/r$/,
		card: {
			title: "You are invited aboard",
			description: "Share a running machine's terminals, live, peer to peer.",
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

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		let path = new URL(request.url).pathname;
		if (path === EVENTS) {
			if (request.method !== "POST") return new Response(null, { status: 405 });
			if (!env.CROWNE_SITE || !env.CROWNE_KEY)
				return new Response(null, { status: 204 });
			return crowne({ key: env.CROWNE_KEY, site: env.CROWNE_SITE }).proxy(
				request,
			);
		}
		let card = CARDS.find((c) => c.pattern.test(path))?.card;
		if (card && (request.method === "GET" || request.method === "HEAD"))
			return preview(request, env, card);
		let name = DISTRO.exec(path)?.[1];
		if (!name || (request.method !== "GET" && request.method !== "HEAD"))
			return env.ASSETS.fetch(request);
		let object = await env.DISTROS.get(name, {
			range: request.headers,
			onlyIf: request.headers,
		});
		if (!object) {
			let asset = await env.ASSETS.fetch(request);
			let html = asset.headers.get("content-type")?.startsWith("text/html");
			return asset.ok && !html
				? asset
				: new Response("No such distro", { status: 404 });
		}
		let headers = new Headers({
			"content-type": "application/octet-stream",
			"accept-ranges": "bytes",
			etag: object.httpEtag,
			"cache-control": "public, max-age=3600, must-revalidate",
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
	},
} satisfies ExportedHandler<Env>;
