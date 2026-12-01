import { createHash } from "node:crypto";
import { appendFile, mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { $ } from "bun";

const ROOT = import.meta.dir;
const APPS: { name: string; assets?: string }[] = [
	{ name: "api" },
	{ name: "tcp" },
	{ name: "web", assets: "dist" },
];
const FORCE = process.argv.includes("--force");
const DRY = process.argv.includes("--dry-run");
const SUMMARY = process.env.GITHUB_STEP_SUMMARY;

/** Adds every file under `dir` to `hash`, by path, in a fixed order. */
async function walk(
	hash: ReturnType<typeof createHash>,
	dir: string,
	skip?: RegExp,
): Promise<void> {
	let files = await readdir(dir, { recursive: true, withFileTypes: true });
	let paths = files
		.filter((f) => f.isFile())
		.map((f) => relative(dir, join(f.parentPath, f.name)))
		.filter((p) => !skip?.test(p))
		.sort();
	for (let p of paths) {
		hash.update(`${p}\0`);
		hash.update(await readFile(join(dir, p)));
		hash.update("\0");
	}
}

/**
 * The hash of what a worker serves: its bundled code, its parsed config, and
 * its static assets. Source maps are not uploaded, so they do not count.
 */
async function fingerprint(cwd: string, assets?: string): Promise<string> {
	let out = await mkdtemp(join(tmpdir(), "cryosleep-deploy-"));
	await $`bunx wrangler deploy --dry-run --outdir ${out}`.cwd(cwd).quiet();
	let config = Bun.JSONC.parse(
		await readFile(join(cwd, "wrangler.jsonc"), "utf8"),
	);
	let hash = createHash("sha256").update(JSON.stringify(config));
	await walk(hash, out, /(\.map|README\.md)$/);
	if (assets) await walk(hash, join(cwd, assets));
	return hash.digest("hex").slice(0, 24);
}

/** The tag of the version that serves all of a worker's traffic, if one does. */
async function live(cwd: string): Promise<string | undefined> {
	try {
		var status: { versions: { version_id: string }[] } = JSON.parse(
			await $`bunx wrangler deployments status --json`.cwd(cwd).text(),
		);
		if (status.versions.length !== 1) return;
		var version: { annotations?: Record<string, string> } = JSON.parse(
			await $`bunx wrangler versions view ${status.versions[0]!.version_id} --json`
				.cwd(cwd)
				.text(),
		);
	} catch (err) {
		console.warn(
			`~> ${cwd}: could not read the live version, so it deploys`,
			err,
		);
		return;
	}
	return version.annotations?.["workers/tag"];
}

/** Migration files that the remote D1 database has not applied. */
async function pending(): Promise<string[]> {
	let cwd = join(ROOT, "apps/api");
	let files = (await readdir(join(cwd, "migrations"))).filter((f) =>
		f.endsWith(".sql"),
	);
	let rows: { results: { name: string }[] }[] = JSON.parse(
		await $`bunx wrangler d1 execute cryosleep --remote --json --command ${"SELECT name FROM d1_migrations"}`
			.cwd(cwd)
			.text(),
	);
	let applied = new Set(rows.flatMap((r) => r.results.map((m) => m.name)));
	return files.filter((f) => !applied.has(f));
}

let lines = ["| | Result | Hash |", "| - | - | - |"];
let report = (name: string, result: string, hash = "") => {
	console.log(`~> ${name}: ${result} ${hash}`.trimEnd());
	lines.push(`| ${name} | ${result} | \`${hash}\` |`);
};

let migrations = await pending();
if (!migrations.length) {
	report("D1", "no new migrations");
} else if (DRY) {
	report("D1", `would apply ${migrations.join(", ")}`);
} else {
	await $`bunx wrangler d1 migrations apply cryosleep --remote`.cwd(
		join(ROOT, "apps/api"),
	);
	report("D1", `applied ${migrations.join(", ")}`);
}

for (let { name: app, assets } of APPS) {
	let cwd = join(ROOT, "apps", app);
	let hash = await fingerprint(cwd, assets);
	let was = await live(cwd);
	if (was === hash && !FORCE) {
		report(app, "unchanged", hash);
		continue;
	}
	if (DRY) {
		report(app, `would deploy (live: ${was ?? "none"})`, hash);
		continue;
	}
	let message = process.env.GITHUB_SHA ?? "local";
	await $`bunx wrangler deploy --tag ${hash} --message ${message}`.cwd(cwd);
	report(app, FORCE && was === hash ? "deployed (forced)" : "deployed", hash);
}

if (SUMMARY) await appendFile(SUMMARY, `## Deploy\n\n${lines.join("\n")}\n`);
