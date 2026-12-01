import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";

import { fetchDistro } from "unkernel";
import current from "unkernel/package.json" with { type: "json" };

import pkg from "./package.json" with { type: "json" };

/**
 * Fetches `name` for the unkernel build in package `from`, and copies it to
 * /distros/<version>/.
 */
async function distro(from: string, version: string): Promise<string> {
	let sdk: { fetchDistro: typeof fetchDistro } = await import(from);
	let image = await sdk.fetchDistro("alpine");
	await mkdir(`public/distros/${version}`, { recursive: true });
	await copyFile(image, `public/distros/${version}/alpine.erofs`);
	return image;
}

await copyFile(
	require.resolve("unkernel/unkernel.wasm"),
	"public/unkernel.wasm",
);
let alpine = await distro("unkernel", current.version);
let bytes = await readFile(alpine);
let info = {
	name: "alpine",
	path: `/distros/${current.version}/alpine.erofs`,
	sha256: createHash("sha256").update(bytes).digest("hex"),
	size: bytes.length,
};
await writeFile("src/distro.json", JSON.stringify(info, null, "\t") + "\n");
console.log(`~> public${info.path} (${(info.size / 1048576).toFixed(1)} MiB)`);

for (let name of Object.keys(pkg.dependencies)) {
	let version = /^unkernel-(.+)$/.exec(name)?.[1];
	if (!version) continue;
	await distro(name, version);
	console.log(`~> public/distros/${version}/alpine.erofs (kept build)`);
}
