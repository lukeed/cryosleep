import type { Plugin } from "vite";

const TURNSTILE = "https://challenges.cloudflare.com";
const DOH = "https://cloudflare-dns.com";

/** The origins the pages call: the API, and the Wisp server for machines' TCP. */
export type Origins = { api: string; tcp: string };

function socket(url: string): string {
	let { host, protocol } = new URL(url);
	return `${protocol === "https:" || protocol === "wss:" ? "wss" : "ws"}://${host}`;
}

/** The response headers for every page, given the API origin the pages call. */
export function security(to: Origins): Record<string, string> {
	let api = new URL(to.api).origin;
	let csp = [
		"default-src 'self'",
		`script-src 'self' 'wasm-unsafe-eval' ${TURNSTILE}`,
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' data:",
		"font-src 'self' data:",
		`connect-src 'self' data: ${api} ${socket(to.api)} ${socket(to.tcp)} ${DOH} ${TURNSTILE}`,
		`frame-src ${TURNSTILE}`,
		"worker-src 'self' blob:",
		"object-src 'none'",
		"base-uri 'none'",
		"form-action 'self'",
		"frame-ancestors 'none'",
	];
	return {
		"Content-Security-Policy": csp.join("; "),
		"Cross-Origin-Opener-Policy": "same-origin",
		"Referrer-Policy": "no-referrer",
		"X-Content-Type-Options": "nosniff",
		"Permissions-Policy": "camera=(), microphone=(), geolocation=()",
	};
}

function rule(path: string, headers: Record<string, string>): string {
	let lines = Object.entries(headers).map(([k, v]) => `  ${k}: ${v}`);
	return [path, ...lines].join("\n");
}

/**
 * Writes Cloudflare's `_headers` into the build, and serves the same headers
 * from `vite preview`.
 */
export function headers(to: Origins): Plugin {
	let all = security(to);
	return {
		name: "cryosleep-headers",
		config: () => ({ preview: { headers: all } }),
		configurePreviewServer(server) {
			server.middlewares.use("/distros/", (_req, res, next) => {
				res.setHeader("Content-Type", "application/octet-stream");
				next();
			});
		},
		generateBundle() {
			this.emitFile({
				type: "asset",
				fileName: "_headers",
				source: `${[
					rule("/*", all),
					rule("/assets/*", {
						"Cache-Control": "public, max-age=31536000, immutable",
					}),
				].join("\n")}\n`,
			});
		},
	};
}
