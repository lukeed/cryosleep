import { appendFile } from "node:fs/promises";

import * as github from "./github";
import { clean, prepare } from "./index";

let env = process.env;
let api = env.INPUT_API || "https://api.cryosleep.dev";
let web = env.INPUT_WEB || "https://cryosleep.dev";
let log = (m: string) => process.stdout.write(`~> ${m}\n`);

try {
	let ctx = await github.context(env);
	let token = () => github.oidc(env, api);
	if (ctx.action === "closed" && ctx.pr) {
		let deleted = await clean({
			repo: ctx.repo,
			pr: ctx.pr,
			api,
			token: await token(),
		});
		log(`deleted ${deleted} pod${deleted === 1 ? "" : "s"} of #${ctx.pr}`);
		process.exit(0);
	}
	let distro: "alpine" | "debian" =
		env.INPUT_DISTRO === "alpine" ? "alpine" : "debian";
	let run = env.INPUT_RUN || undefined;
	let start = env.INPUT_START || undefined;
	let shared = await prepare({
		root: env.GITHUB_WORKSPACE || process.cwd(),
		run,
		start,
		distro,
		memory: Number(env.INPUT_MEMORY) || 1024,
		title: ctx.pr ? `${ctx.repo}#${ctx.pr}` : ctx.repo,
		api,
		web,
		token,
		log,
	});
	log(shared.url);
	if (env.GITHUB_OUTPUT)
		await appendFile(env.GITHUB_OUTPUT, `url=${shared.url}\n`);
	let done = [
		run && `\`${run}\` already ran`,
		start && `\`${start}\` is running`,
	]
		.filter(Boolean)
		.join(", and ");
	await github.comment(
		ctx,
		[
			"### 🧊 Preflight",
			`This pull request is frozen in a running machine${done ? `: ${done}` : ""}.`,
			"",
			`**[Thaw it in your browser →](${shared.url})**`,
			"",
			`<sub>${distro} · ${(shared.size / 1048576).toFixed(1)} MiB · melts ${new Date(shared.expires).toUTCString()}</sub>`,
		].join("\n"),
	);
} catch (err) {
	process.stderr.write(
		`::error::${err instanceof Error ? err.message : String(err)}\n`,
	);
	process.exit(1);
}
