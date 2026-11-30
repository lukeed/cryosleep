import type { Template } from "@bongo/bongo";

export type Link = { title: string; path: string; current: boolean };
export type Group = { title: string; pages: Link[] };

const GROUPS = ["Start", "Packages"];

/**
 * The docs pages for the sidebar, by group, then by each page's `order`.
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
				current: p.path === current,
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
