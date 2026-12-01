import { expect, setDefaultTimeout, test } from "bun:test";

import * as utils from "./utils";

import type { Template } from "@bongo/bongo";

setDefaultTimeout(5_000);

function page(path: string, params: Template.Params = {}): Template.PageInfo {
	let slug = path.split("/").filter(Boolean);
	return {
		path,
		url: "https://cryosleep.dev" + path,
		title: slug.at(-1) ?? "",
		summary: "",
		section: slug.length > 2 ? slug[1] : "",
		tags: [],
		headings: [],
		params,
		draft: false,
	};
}

test("releases: newest version first, a prerelease below its release", () => {
	let pages = [
		page("/docs/pod/"),
		page("/docs/releases/v0.2.0-rc.1/"),
		page("/docs/releases/v0.10.0/"),
		page("/docs/releases/v0.2.0/"),
		page("/docs/releases/v0.2.0-rc.10/"),
		page("/docs/releases/v0.2.0-beta.3/"),
		page("/docs/releases/v0.9.1/"),
	];
	expect(utils.releases(pages).map((p) => p.title)).toEqual([
		"v0.10.0",
		"v0.9.1",
		"v0.2.0",
		"v0.2.0-rc.10",
		"v0.2.0-rc.1",
		"v0.2.0-beta.3",
	]);
});

test("nav: a page is current on its own path, and a parent of the paths below it", () => {
	let pages = [
		page("/docs/", { group: "Start", order: 1 }),
		page("/docs/releases/", { group: "Start", order: 3 }),
		page("/docs/releases/v0.1.0/", { group: "Releases" }),
	];
	let current = (path: string) =>
		utils.nav(pages, path)[0].pages.map((l) => [l.path, l.current]);
	expect(current("/docs/releases/v0.1.0/")).toEqual([
		["/docs/", undefined],
		["/docs/releases/", "true"],
	]);
	expect(current("/docs/releases/")).toEqual([
		["/docs/", undefined],
		["/docs/releases/", "page"],
	]);
	expect(current("/docs/")).toEqual([
		["/docs/", "page"],
		["/docs/releases/", undefined],
	]);
});
