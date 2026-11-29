import index from "../demos.json";

/** A demo pod the site serves from /demos/<file>, built by `bun run demos`. */
export type Demo = {
	file: string;
	/** The pod's key. Demos are public, so it ships with the site. */
	key: string;
	size: number;
	/** A pod resumes only on the unkernel build that made it. */
	unkernel: string;
	title: string;
	distro: string;
	memory: number;
};

/** What the open page says about a demo before it thaws. */
export type Page = { label: string; heading: string; body: string };

export const DEMOS: Record<string, Demo> = index;

export const PAGES: Record<string, Page> = {
	pod: {
		label: "pod · demo",
		heading: "A machine frozen mid-command",
		body: "A counter was running when this machine froze. Thaw it: the counter carries on from the same number, because memory, processes and terminals are all in the pod.",
	},
	blackbox: {
		label: "blackbox · demo",
		heading: "A bug, sent as a link",
		body: "Someone hit a bug and froze the machine it happened on. Thaw it to see the failing test, the steps in the terminal, and the code. Then fix it.",
	},
	preflight: {
		label: "preflight · demo",
		heading: "The machine a pull request got",
		body: "preflight ran in CI for this pull request: it built the branch, started the site, and froze the machine. Thaw it to try the change instead of reading it.",
	},
};

/** The demo at /d/<name>, with what the page says about it. */
export function find(path: string): (Demo & Page) | undefined {
	let name = /^\/d\/([a-z]+)$/.exec(path)?.[1];
	let demo = name ? DEMOS[name] : undefined;
	let page = name ? PAGES[name] : undefined;
	return demo && page ? { ...demo, ...page } : undefined;
}
