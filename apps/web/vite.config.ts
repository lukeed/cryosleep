import { fileURLToPath } from "node:url";

import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

const packages = fileURLToPath(new URL("../../packages", import.meta.url));

export default defineConfig({
	plugins: [solid()],
	resolve: {
		alias: [
			{
				find: /^@cryosleep\/(\w+)$/,
				replacement: `${packages}/$1/src/index.ts`,
			},
		],
	},
	// The unkernel SDK is one ~950 kB chunk, loaded only when a machine thaws.
	build: { target: "es2023", chunkSizeWarningLimit: 1000 },
	server: { port: 5173 },
});
