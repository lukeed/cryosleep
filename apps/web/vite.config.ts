import { fileURLToPath } from "node:url";

import { defineConfig, loadEnv } from "vite";
import solid from "vite-plugin-solid";

import { headers } from "./headers";

const packages = fileURLToPath(new URL("../../packages", import.meta.url));
const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig(({ mode }) => {
	let api =
		loadEnv(mode, root, "VITE_").VITE_API ?? "https://api.cryosleep.dev";
	let tcp = loadEnv(mode, root, "VITE_").VITE_TCP ?? "wss://tcp.cryosleep.dev/";
	return {
		plugins: [solid(), headers({ api, tcp })],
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
		// The unkernel SDK is one ~950 kB chunk, loaded only when a machine thaws.
		build: { target: "es2023", chunkSizeWarningLimit: 1000 },
		server: { port: 5173 },
	};
});
