import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";

import { fetchDistro } from "unkernel";

let require = createRequire(import.meta.url);
await mkdir("public/distros", { recursive: true });
await copyFile(
	require.resolve("unkernel/unkernel.wasm"),
	"public/unkernel.wasm",
);
let alpine = await fetchDistro("alpine");
await copyFile(alpine, "public/distros/alpine.erofs");
let bytes = await readFile(alpine);
let info = {
	name: "alpine",
	path: "/distros/alpine.erofs",
	sha256: createHash("sha256").update(bytes).digest("hex"),
	size: bytes.length,
};
await writeFile("src/distro.json", JSON.stringify(info, null, "\t") + "\n");
console.log(
	`~> public/unkernel.wasm, public/distros/alpine.erofs (${(info.size / 1048576).toFixed(1)} MiB)`,
);
