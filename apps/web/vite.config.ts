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
	build: { target: "es2023" },
	server: { port: 5173 },
});
