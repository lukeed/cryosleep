import current from "unkernel/package.json" with { type: "json" };
import KERNEL from "unkernel/unkernel.wasm?url";
import KERNEL_0_2_0_261127 from "unkernel-0.2.0-261127-3b71fa5/unkernel.wasm?url";

/** What the site needs of an unkernel build to run its machines. */
export type Sdk = Pick<typeof import("unkernel"), "createKernel" | "NetStack">;

/** An unkernel build: its kernel, its SDK, and where its distro images live. */
export type Engine = {
	version: string;
	/** The kernel's URL. */
	kernel: string;
	/** Where its distro images are: `${distros}/alpine.erofs`. */
	distros: string;
	sdk(): Promise<Sdk>;
};

/** The build new machines boot. */
export const CURRENT: Engine = {
	version: current.version,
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
