import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig, loadEnv } from "vite";
import solid from "vite-plugin-solid";

import { headers } from "./headers";

import type { Connect, Plugin } from "vite";

const packages = fileURLToPath(new URL("../../packages", import.meta.url));
const root = fileURLToPath(new URL(".", import.meta.url));

/** Serves the pods `bun run demos` built, as the web worker serves them from R2. */
function demos(): Plugin {
	let serve: Connect.NextHandleFunction = (req, res, next) => {
		let file = /^\/([a-z]+-[0-9a-f]{16}\.pod)$/.exec(req.url ?? "")?.[1];
		if (!file) return next();
		readFile(join(root, ".demos", file)).then(
			(bytes) => {
				res.setHeader("Content-Type", "application/octet-stream");
				res.end(bytes);
			},
			() => {
				res.statusCode = 404;
				res.end("No such demo");
			},
		);
	};
	return {
		name: "cryosleep-demos",
		configureServer: (server) => void server.middlewares.use("/demos", serve),
		configurePreviewServer: (server) =>
			void server.middlewares.use("/demos", serve),
	};
}

export default defineConfig(({ mode }) => {
	let api =
		loadEnv(mode, root, "VITE_").VITE_API ?? "https://api.cryosleep.dev";
	let tcp = loadEnv(mode, root, "VITE_").VITE_TCP ?? "wss://tcp.cryosleep.dev/";
	return {
		plugins: [solid(), headers({ api, tcp }), demos()],
		define: {
			"import.meta.env.VITE_API": JSON.stringify(api),
			"import.meta.env.VITE_TCP": JSON.stringify(tcp),
		},
		optimizeDeps: { exclude: ["@ui-sdk/core"] },
		resolve: {
			alias: [
				{
					find: /^@cryosleep\/(\w+)\/(\w+)$/,
					replacement: `${packages}/$1/src/$2.ts`,
				},
				{
					find: /^@cryosleep\/(\w+)$/,
					replacement: `${packages}/$1/src/index.ts`,
				},
			],
		},
		// Each unkernel SDK is one chunk of up to ~1.4 MB, loaded only when a machine starts.
		build: { target: "es2023", chunkSizeWarningLimit: 1500 },
		server: { port: 5173 },
	};
});
