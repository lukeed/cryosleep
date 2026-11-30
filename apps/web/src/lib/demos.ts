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

/** What a demo page says: before the thaw, and above the running machine. */
export type Page = {
	label: string;
	heading: string;
	body: string;
	/** What to try once it runs. */
	steps: string[];
};

export const DEMOS: Record<string, Demo> = index;

export const PAGES: Record<string, Page> = {
	pod: {
		label: "pod · demo",
		heading: "A machine frozen mid-command",
		body: "A counter was running when this machine froze. Restore it: the counter carries on from the same number, because memory, processes and terminals are all in the pod.",
		steps: [
			"The counter kept its number through the freeze.",
			"Press Ctrl-C to stop it, then look around: ls, cat README, vi.",
			"Share, then Create link, makes a link to your own copy.",
		],
	},
	blackbox: {
		label: "blackbox · demo",
		heading: "A bug, sent as a link",
		body: "Someone hit a bug and froze the machine it happened on. Restore it to see the failing test, the steps in the terminal, and the code. Then fix it.",
		steps: [
			"Read BUG.md, then open total.sh in vi.",
			"Fix the bug, and run sh test.sh until it passes.",
			"Share sends your fixed machine back as a link.",
		],
	},
	shuttle: {
		label: "shuttle · demo",
		heading: "Move a running machine",
		body: "This machine has a counter running. Move it: it stops here and carries on wherever you open its link, mid-count.",
		steps: [
			"Press Move, then Stop and move.",
			"Scan the code with your phone, or open the link on another computer.",
			"The counter carries on from the number it stopped at.",
		],
	},
	preflight: {
		label: "preflight · demo",
		heading: "The machine a pull request got",
		body: "preflight ran in CI for this pull request: it built the branch, started the site, and froze the machine. Restore it to try the change instead of reading it.",
		steps: [
			"The first tab runs the site's server; the second is a shell in the project.",
			"Run wget -qO- localhost:8080 to see the page this branch builds.",
			"Edit src/index.html, run sh build.sh, and fetch it again.",
		],
	},
};

/** The demo at /d/<name>, with what the page says about it. */
export function find(path: string): (Demo & Page) | undefined {
	let name = /^\/d\/([a-z]+)$/.exec(path)?.[1];
	let demo = name ? DEMOS[name] : undefined;
	let page = name ? PAGES[name] : undefined;
	return demo && page ? { ...demo, ...page } : undefined;
}
