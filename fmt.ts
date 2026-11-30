import { existsSync } from "node:fs";

/**
 * What tidy formats here. SVGs are left out: they are pixel art, tidy would put
 * each shape on its own line, and it has no way to skip a file.
 */
const FORMATTED = /\.(?:ts|tsx|js|mjs|json|jsonc|md|ya?ml|toml|css|html|hbs)$/;

/**
 * Formats with tidy, as `bun fmt` runs a project's fmt script; `--check` only
 * lists what needs it.
 */
let check = process.argv.includes("--check");
let listed =
	await Bun.$`git ls-files --cached --others --exclude-standard`.text();
let files = listed
	.split("\n")
	.filter((f) => FORMATTED.test(f) && !f.endsWith(".lock") && existsSync(f));
let tidy = Bun.spawn(["tidy", check ? "check" : "up", ...files], {
	stdio: ["inherit", "inherit", "inherit"],
});
process.exit(await tidy.exited);
