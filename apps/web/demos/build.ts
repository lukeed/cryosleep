import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import * as preflight from "@cryosleep/preflight";
import * as shuttle from "@cryosleep/shuttle";
import { createKernel, fetchDistro } from "unkernel";
import meta from "unkernel/package.json" with { type: "json" };

import type { Manifest, Pod } from "@cryosleep/pod";
import type { KernelInstance, Pty } from "unkernel";

const ROOT = import.meta.dir;
const MEMORY = 256;
const SIZE = { cols: 100, rows: 30 };
/**
 * The shell asks where the cursor is before each prompt, and waits for the
 * answer.
 */
const ASKS_CURSOR = "\x1b[6n";
const PROMPT = /⇒/;

/** A terminal session the script types into, and reads back. */
type Session = {
	/**
	 * Types `line`, then waits for `until` in what follows it: by default, the
	 * next prompt.
	 */
	run(line: string, until?: RegExp): Promise<void>;
	wait(pattern: RegExp): Promise<void>;
};

function session(pty: Pty): Session {
	let seen = "";
	let decoder = new TextDecoder();
	let reader = pty.output.getReader();
	void (async () => {
		for (let r = await reader.read(); !r.done; r = await reader.read()) {
			let text = decoder.decode(r.value, { stream: true });
			seen += text;
			if (text.includes(ASKS_CURSOR)) void pty.write("\x1b[1;1R");
		}
	})().catch(() => {});
	let mark = 0;
	let wait = async (pattern: RegExp) => {
		let deadline = Date.now() + 30_000;
		while (!pattern.test(seen.slice(mark))) {
			if (Date.now() > deadline)
				throw new Error(`Never saw ${pattern}:\n${seen.slice(-800)}`);
			await Bun.sleep(100);
		}
	};
	return {
		wait,
		async run(line, until = PROMPT) {
			mark = seen.length;
			await pty.write(`${line}\r`);
			await wait(until);
		},
	};
}

async function write(
	vm: KernelInstance,
	files: Record<string, string>,
): Promise<void> {
	for (let [path, text] of Object.entries(files)) {
		let r = await vm.exec(
			"sh",
			["-c", `mkdir -p "$(dirname "$1")" && cat > "$1"`, "sh", path],
			{ input: text },
		);
		if (r.exitCode !== 0) throw new Error(`Writing ${path}: ${r.stderr}`);
	}
}

/**
 * Boots from the site's own copy of the distro: a pod restores only where the
 * image looks exactly as it did at the freeze, over the same kind of source.
 */
async function boot(distro: Manifest.Distro): Promise<KernelInstance> {
	let vm = await createKernel({ distro: distro.url, memoryMiB: MEMORY });
	await vm.exec("true");
	return vm;
}

async function shell(vm: KernelInstance): Promise<Session> {
	let s = session(await vm.spawn(undefined, [], { detachable: true, ...SIZE }));
	await s.wait(PROMPT);
	return s;
}

export const FROZEN = `This machine was frozen mid-command.

The counter below was running when it froze. It restored
in your browser and carries on from the same number:
memory, processes and terminal, all in one file.

Ctrl-C stops it. Then it is your machine: try ls, vi,
or uname -a.
`;

export const MOVING = `This machine is counting. Move it, mid-count.

Press Move: it stops in this tab and travels as a link.
Scan the code with your phone, or open the link on
another computer. The counter carries on there, from
the number it stopped at.
`;

/**
 * Frozen mid-command: a counter that keeps counting after it thaws, with
 * `readme` above it.
 */
export async function counter(
	distro: Manifest.Distro,
	readme: string,
	title: string,
): Promise<Pod> {
	let vm = await boot(distro);
	await write(vm, { "/home/user/README": readme });
	let s = await shell(vm);
	await s.run("clear; cat README");
	await s.run(
		`n=0; while :; do n=$((n+1)); printf '\\r  counting: %d ' "$n"; sleep 1; done`,
		/counting: 6 /,
	);
	return shuttle.suspend(vm, { title, distro });
}

/** A bug as a link: the failing test and the steps that led to it. */
export async function bug(distro: Manifest.Distro): Promise<Pod> {
	let vm = await boot(distro);
	await write(vm, {
		"/home/user/checkout/BUG.md": `# The checkout total is wrong

Three items: 10, 20 and 30. The total should be 60.

Steps: sh test.sh
Fix it in total.sh, then run sh test.sh again.
`,
		"/home/user/checkout/prices.txt": "10\n20\n30\n",
		"/home/user/checkout/total.sh":
			"#!/bin/sh\nawk 'NR > 1 { sum += $1 } END { print sum }' \"$1\"\n",
		"/home/user/checkout/test.sh": `#!/bin/sh
got=$(sh total.sh prices.txt)
if [ "$got" = 60 ]; then
	echo "PASS  the total is 60"
else
	echo "FAIL  expected 60, got $got"
	exit 1
fi
`,
	});
	let s = await shell(vm);
	await s.run("clear; cd checkout");
	await s.run("cat BUG.md");
	await s.run("sh test.sh", /FAIL {2}expected 60, got 50[\s\S]*⇒/);
	return shuttle.suspend(vm, { title: "bug: checkout total", distro });
}

/**
 * The site's alpine image, as a pod records it: frozen against `web`'s copy, so
 * it restores where that copy is served.
 *
 * @example
 * 	let distro = await alpine("https://cryosleep.dev");
 */
export async function alpine(web: string): Promise<Manifest.Distro> {
	let bytes = await readFile(await fetchDistro("alpine"));
	return {
		name: "alpine",
		url: `${web}/distros/${meta.version}/alpine.erofs`,
		sha256: createHash("sha256").update(bytes).digest("hex"),
		size: bytes.length,
	};
}

/**
 * The machine preflight makes for the starboard sample project, its server
 * running.
 */
export function starboard(web: string): Promise<Pod> {
	return preflight.build({
		root: join(ROOT, "starboard"),
		run: "sh build.sh",
		start: "sh serve.sh",
		distro: "alpine",
		memory: MEMORY,
		title: "starboard, pull request #12",
		web,
	});
}
