import { existsSync } from "node:fs";
import { chmod, cp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

import { $ } from "bun";

const ROOT = import.meta.dir;
const PACKAGES = join(ROOT, "packages");
const require = createRequire(import.meta.url);

/**
 * Inlines unkernel's package.json (its version), which an external import would
 * lose its JSON attribute for.
 */
const inlineVersion: Bun.BunPlugin = {
	name: "inline-unkernel-version",
	setup(build) {
		build.onResolve({ filter: /^unkernel\/package\.json$/ }, () => ({
			path: require.resolve("unkernel/package.json", {
				paths: [join(PACKAGES, "pod")],
			}),
		}));
	},
};

type Manifest = {
	name: string;
	bin?: Record<string, string>;
	exports?: Record<string, string | { default: string }>;
	dependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
};

let names = (await readdir(PACKAGES)).sort();
for (let name of names)
	await rm(join(PACKAGES, name, "dist"), { recursive: true, force: true });

for (let name of names) {
	let dir = join(PACKAGES, name);
	let pkg: Manifest = JSON.parse(
		await readFile(join(dir, "package.json"), "utf8"),
	);
	let external = [
		...Object.keys(pkg.dependencies ?? {}),
		...Object.keys(pkg.peerDependencies ?? {}),
	];
	let entries = [
		...new Set(
			[
				"src/bin.ts",
				...Object.values(pkg.exports ?? {})
					.map((e) => (typeof e === "string" ? e : e.default))
					.filter((e) => e.startsWith("./dist/") && e.endsWith(".js"))
					.map((e) => e.replace(/^\.\/dist\/(.+)\.js$/, "src/$1.ts")),
			].map((f) => join(dir, f)),
		),
	].filter((f) => existsSync(f));
	let result = await Bun.build({
		entrypoints: entries,
		root: join(dir, "src"),
		outdir: join(dir, "dist"),
		target: pkg.bin ? "node" : "browser",
		format: "esm",
		splitting: true,
		external: pkg.bin
			? external
			: [...external, "@cryosleep/*", "node:*", "bun", "cloudflare:*"],
		plugins: [inlineVersion],
		minify: false,
	});
	if (!result.success) {
		for (let log of result.logs) console.error(log);
		process.exit(1);
	}
	let bin = join(dir, "dist/bin.js");
	if (existsSync(bin)) {
		await writeFile(
			bin,
			"#!/usr/bin/env node\n" +
				(await readFile(bin, "utf8")).replace(/^#!.*\n/, ""),
		);
		await chmod(bin, 0o755);
	}
	let size = result.outputs.reduce((n, o) => n + o.size, 0);
	console.log(
		`~> ${pkg.name.padEnd(22)} ${(size / 1024).toFixed(1).padStart(7)} kB`,
	);
}

await rm(join(ROOT, ".types"), { recursive: true, force: true });
await $`bun x tsc -p tsconfig.build.json`.cwd(ROOT);
for (let name of names) {
	let types = join(ROOT, ".types", name, "src");
	if (existsSync(types))
		await cp(types, join(PACKAGES, name, "dist"), { recursive: true });
}
await rm(join(ROOT, ".types"), { recursive: true, force: true });
