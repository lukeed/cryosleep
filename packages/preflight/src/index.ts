import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import * as blackbox from "@cryosleep/blackbox";
import * as shuttle from "@cryosleep/shuttle";
import { createKernel, directBackend, fetchDistro, nodeFs } from "unkernel";

import type { Shared } from "@cryosleep/blackbox";
import type { Pod } from "@cryosleep/pod";
import type { KernelInstance, Pty } from "unkernel";

const WEB = "https://cryosleep.dev";

export type Build = {
	/** The project folder to copy in. */
	root: string;
	/** Prepares the machine, in the project folder. */
	run?: string;
	/** Left running in its own terminal. */
	start?: string;
	distro?: "alpine" | "debian";
	/** Guest memory in MiB. @default 1024 */
	memory?: number;
	title?: string;
	/** Where the pod says its distro lives. @default "https://cryosleep.dev" */
	web?: string;
	log?: (message: string) => void;
};

export type Options = Build & {
	api?: string;
	/** A bearer token for the upload: a GitHub OIDC token in CI. */
	token: string | (() => Promise<string>);
};

type Index = {
	distros: { name: string; file: string; size: number; sha256: string }[];
};

function drain(pty: Pty): void {
	let reader = pty.output.getReader();
	void (async () => {
		while (!(await reader.read()).done);
	})().catch(() => {});
}

async function must(
	vm: KernelInstance,
	label: string,
	script: string,
	cwd?: string,
): Promise<string> {
	let r = await vm.exec("sh", ["-lc", script], { cwd });
	if (r.exitCode !== 0)
		throw new Error(
			`${label} failed with ${r.exitCode ?? `signal ${r.signal}`}:\n${(r.stdout + r.stderr).trim().split("\n").slice(-30).join("\n")}`,
		);
	return r.stdout;
}

/**
 * Boots a distro, copies the project in, runs `run`, leaves a shell (and
 * `start`) waiting, and freezes it.
 *
 * @example
 * 	let p = await preflight.build({ root: ".", run: "npm ci" });
 */
export async function build(options: Build): Promise<Pod> {
	let { distro = "debian", memory = 1024, web = WEB, log = () => {} } = options;
	log(`fetching ${distro}`);
	let image = await fetchDistro(distro);
	let index: Index = JSON.parse(
		await readFile(join(dirname(image), "distros.json"), "utf8"),
	);
	let entry = index.distros.find((d) => d.name === distro);
	if (!entry) throw new Error(`No ${distro} in the unkernel release`);

	let url = `${web}/distros/${entry.file}`;
	log(`booting from ${url}`);
	let vm = await createKernel({
		distro: url,
		net: directBackend(),
		memoryMiB: memory,
	});
	try {
		await vm.exec("true");
		let name = basename(options.root).replace(/[^\w.-]/g, "-") || "project";
		let dir = `/home/user/${name}`;
		log(`copying ${options.root} to ${dir}`);
		let mount = await vm.mount("/mnt/project", nodeFs(options.root), {
			readOnly: true,
		});
		await must(
			vm,
			"copying the project",
			`mkdir -p ${dir} && tar -C /mnt/project --exclude=./.git -cf - . | tar -C ${dir} -xf -`,
		);
		await mount.unmount();

		if (options.run) {
			log(`running: ${options.run}`);
			await must(vm, options.run, options.run, dir);
		}
		if (options.start) {
			log(`starting: ${options.start}`);
			drain(
				await vm.spawn("sh", ["-lc", options.start], {
					cwd: dir,
					detachable: true,
					cols: 120,
					rows: 32,
				}),
			);
		}
		drain(
			await vm.spawn(undefined, [], {
				cwd: dir,
				detachable: true,
				cols: 120,
				rows: 32,
			}),
		);
		await new Promise((r) => setTimeout(r, options.start ? 3000 : 500));

		log("freezing");
		return await shuttle.suspend(vm, {
			title: options.title,
			distro: {
				name: distro,
				url,
				sha256: entry.sha256,
				size: entry.size,
			},
		});
	} finally {
		vm.stop();
	}
}

/**
 * Builds the machine, as `build` does, and uploads it.
 *
 * @example
 * 	let { url } = await preflight.prepare({ root: ".", run: "npm ci", token: oidc });
 */
export async function prepare(options: Options): Promise<Shared> {
	let pod = await build(options);
	options.log?.("uploading");
	return blackbox.share(pod, {
		api: options.api,
		web: options.web ?? WEB,
		token: options.token,
	});
}

/**
 * Deletes the pods of a closed pull request.
 *
 * @example
 * 	await preflight.clean({ repo: "owner/name", pr: 12, token: oidc });
 */
export async function clean(options: {
	repo: string;
	pr: number;
	api?: string;
	token: string;
}): Promise<number> {
	let api = options.api ?? "https://api.cryosleep.dev";
	let res = await fetch(
		`${api}/api/pods?repo=${encodeURIComponent(options.repo)}&pr=${options.pr}`,
		{
			method: "DELETE",
			headers: { authorization: `Bearer ${options.token}` },
		},
	);
	if (!res.ok)
		throw new Error(`Cleanup failed (${res.status}): ${await res.text()}`);
	let body: { deleted: number } = await res.json();
	return body.deleted;
}
