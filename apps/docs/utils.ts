import type { Template } from "@bongo/bongo";

export type Link = {
	title: string;
	path: string;
	current: "page" | "true" | undefined;
};
export type Group = { title: string; pages: Link[] };

const GROUPS = ["Start", "Packages"];
const HOME = "/docs/";

/**
 * The docs pages for the sidebar, by group, then by each page's `order`. A page
 * is current on its own path, and on the paths below it as their parent, as
 * `/docs/releases/` is on `/docs/releases/v0.1.0/`.
 *
 * @example
 * 	$utils.nav($pages, $page.path);
 */
export function nav(pages: Template.PageInfo[], current: string): Group[] {
	return GROUPS.map((title) => ({
		title,
		pages: pages
			.filter((p) => p.params.group === title)
			.toSorted((a, b) => Number(a.params.order) - Number(b.params.order))
			.map((p) => ({
				title: p.title,
				path: p.path,
				current:
					p.path === current
						? "page"
						: p.path !== HOME && current.startsWith(p.path)
							? "true"
							: undefined,
			})),
	}));
}

/**
 * The pages before and after the current one, in sidebar order.
 *
 * @example
 * 	$utils.pager($pages, $page.path).next;
 */
export function pager(
	pages: Template.PageInfo[],
	current: string,
): { prev?: Link; next?: Link } {
	let links = nav(pages, current).flatMap((g) => g.pages);
	let at = links.findIndex((l) => l.path === current);
	return at === -1 ? {} : { prev: links[at - 1], next: links[at + 1] };
}

/**
 * The release pages, newest version first. A prerelease sorts below its
 * release.
 *
 * @example
 * 	$utils.releases($pages).map((p) => p.title); //=> ["v0.2.0", "v0.2.0-rc.1", "v0.1.0"]
 */
export function releases(pages: Template.PageInfo[]): Template.PageInfo[] {
	let order = (a: string, b: string) =>
		a.localeCompare(b, "en", { numeric: true });
	return pages
		.filter((p) => p.section === "releases")
		.toSorted((a, b) => {
			let [x, xpre = ""] = a.title.split(/-(.*)/);
			let [y, ypre = ""] = b.title.split(/-(.*)/);
			if (x !== y) return order(y, x);
			if (!xpre || !ypre) return Number(!ypre) - Number(!xpre);
			return order(ypre, xpre);
		});
}
