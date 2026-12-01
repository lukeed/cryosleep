import current from "unkernel/package.json" with { type: "json" };
import KERNEL from "unkernel/unkernel.wasm?url";
import KERNEL_0_2_0_261127 from "unkernel-0.2.0-261127-3b71fa5/unkernel.wasm?url";

/** What the site needs of an unkernel build to run its machines. */
export type Sdk = Pick<typeof import("unkernel"), "createKernel" | "NetStack">;

/** An unkernel build: its kernel, its SDK, and where its distro images live. */
export type Engine = {
	version: string;
	/**
	 * Its kernel's hash as a pod's public description gives it, so a link names
	 * its build before the pod downloads.
	 */
	build: string;
	/** The kernel's URL. */
	kernel: string;
	/** Where its distro images are: `${distros}/alpine.erofs`. */
	distros: string;
	sdk(): Promise<Sdk>;
};

/** The build new machines boot. */
export const CURRENT: Engine = {
	version: current.version,
	build: "7123967832de78d9",
	kernel: KERNEL,
	distros: `/distros/${current.version}`,
	sdk: () => import("unkernel"),
};

/**
 * Older builds, kept so that pods frozen on them still restore. A pod lives 30
 * days, so a build can go 30 days after the site stopped booting it. Each one
 * is an `unkernel-<version>` alias in package.json, with its distro images
 * uploaded under `/distros/<version>/`.
 */
export const KEPT: Engine[] = [
	{
		version: "0.2.0-261127-3b71fa5",
		build: "7a4e790e8c00851a",
		kernel: KERNEL_0_2_0_261127,
		distros: "/distros/0.2.0-261127-3b71fa5",
		sdk: () =>
			import("unkernel-0.2.0-261127-3b71fa5") as unknown as Promise<Sdk>,
	},
];

/**
 * The build that runs pods frozen on unkernel `version`, or undefined when the
 * site no longer keeps it.
 *
 * @example
 * 	let e = engine(p.manifest.kernel.unkernel);
 */
export function engine(version: string): Engine | undefined {
	return [CURRENT, ...KEPT].find((e) => e.version === version);
}

/**
 * The build whose kernel a pod's public description names, or undefined when
 * the site does not keep it.
 *
 * @example
 * 	let e = built(info.public.kernel);
 */
export function built(hash: string): Engine | undefined {
	return [CURRENT, ...KEPT].find((e) => e.build === hash);
}

const compiled = new Map<string, Promise<WebAssembly.Module>>();

/**
 * Downloads and compiles `e`'s kernel, once for every machine that runs on it.
 *
 * @example
 * 	let kernel = await compile(CURRENT);
 */
export function compile(e: Engine): Promise<WebAssembly.Module> {
	let found = compiled.get(e.version);
	if (found) return found;
	let started = WebAssembly.compileStreaming(fetch(e.kernel));
	compiled.set(e.version, started);
	started.catch(() => compiled.delete(e.version));
	return started;
}
