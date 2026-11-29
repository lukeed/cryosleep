type Env = {
	ASSETS: Fetcher;
	DISTROS: R2Bucket;
};

const DISTRO = /^\/distros\/([a-z0-9]+\.(?:erofs|ext4))$/;

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		let name = DISTRO.exec(new URL(request.url).pathname)?.[1];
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
