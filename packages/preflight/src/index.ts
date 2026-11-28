import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import * as blackbox from "@cryosleep/blackbox";
import * as shuttle from "@cryosleep/shuttle";
import { createKernel, directBackend, fetchDistro, nodeFs } from "unkernel";

import type { Shared } from "@cryosleep/blackbox";
import type { KernelInstance, Pty } from "unkernel";

export type Options = {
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
	api?: string;
	web?: string;
	/** A bearer token for the upload: a GitHub OIDC token in CI. */
	token: string | (() => Promise<string>);
	log?: (message: string) => void;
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
 * Boots a distro, copies the project in, runs `run`, leaves a shell (and `start`) waiting, freezes it, and uploads it.
 * @example let { url } = await preflight.prepare({ root: ".", run: "npm ci", token: oidc });
 */
export async function prepare(options: Options): Promise<Shared> {
	let {
		distro = "debian",
		memory = 1024,
		web = "https://cryosleep.dev",
		log = () => {},
	} = options;
	log(`fetching ${distro}`);
	let image = await fetchDistro(distro);
	let index: Index = JSON.parse(
		await readFile(join(dirname(image), "distros.json"), "utf8"),
	);
	let entry = index.distros.find((d) => d.name === distro);
	if (!entry) throw new Error(`No ${distro} in the unkernel release`);

	log("booting");
	let vm = await createKernel({
		distro: image,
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
		let pod = await shuttle.suspend(vm, {
			title: options.title,
			distro: {
				name: distro,
				url: `${web}/distros/${entry.file}`,
				sha256: entry.sha256,
				size: entry.size,
			},
		});
		log("uploading");
		return await blackbox.share(pod, {
			api: options.api,
			web,
			token: options.token,
		});
	} finally {
		vm.stop();
	}
}

/**
 * Deletes the pods of a closed pull request.
 * @example await preflight.clean({ repo: "owner/name", pr: 12, token: oidc });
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
