import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import * as pod from "@cryosleep/pod";
import meta from "unkernel/package.json" with { type: "json" };

import { alpine, bug, counter, FROZEN, MOVING, starboard } from "./demos/build";

import type { Pod } from "@cryosleep/pod";
import type { Demo } from "./src/lib/demos";

const ROOT = import.meta.dir;
const OUT = join(ROOT, ".demos");
const INDEX = join(ROOT, "src/demos.json");
const WEB = "https://cryosleep.dev";

async function sealed(name: string, p: Pod): Promise<Demo> {
	let { stream, key } = await pod.seal(p);
	let bytes = new Uint8Array(await new Response(stream).arrayBuffer());
	let hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
	let file = `${name}-${hash}.pod`;
	await writeFile(join(OUT, file), bytes);
	console.log(`~> .demos/${file} (${(bytes.length / 1048576).toFixed(1)} MiB)`);
	return {
		file,
		key,
		size: bytes.length,
		unkernel: p.manifest.kernel.unkernel,
		title: p.manifest.title ?? name,
		distro: p.manifest.distro?.name ?? "base shell",
		memory: p.manifest.memory,
	};
}

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
let distro = await alpine(WEB);

let demos: Record<string, Demo> = {
	pod: await sealed("pod", await counter(distro, FROZEN, "frozen mid-command")),
	shuttle: await sealed(
		"shuttle",
		await counter(distro, MOVING, "a machine to move"),
	),
	blackbox: await sealed("blackbox", await bug(distro)),
	preflight: await sealed("preflight", await starboard(WEB)),
};
await writeFile(INDEX, `${JSON.stringify(demos, null, "\t")}\n`);
console.log(`~> src/demos.json (unkernel ${meta.version})`);
console.log("\nUpload, then deploy:");
for (let d of Object.values(demos))
	console.log(
		`  bunx wrangler r2 object put cryosleep-distros/demos/${d.file} --file .demos/${d.file} --remote`,
	);
