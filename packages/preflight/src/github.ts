import { readFile } from "node:fs/promises";

const MARKER = "<!-- cryosleep-preflight -->";

export type Context = {
	api: string;
	repo: string;
	pr: number | undefined;
	action: string | undefined;
	token: string;
};

/**
 * The workflow's event: the repository, pull request number and action, from
 * the runner's environment.
 *
 * @example
 * 	let ctx = await github.context(process.env);
 */
export async function context(
	env: Record<string, string | undefined>,
): Promise<Context> {
	let repo = env.GITHUB_REPOSITORY;
	if (!repo)
		throw new Error(
			"GITHUB_REPOSITORY is not set; run this inside GitHub Actions",
		);
	let event: Record<string, unknown> = {};
	if (env.GITHUB_EVENT_PATH)
		event = JSON.parse(
			await readFile(env.GITHUB_EVENT_PATH, "utf8").catch(() => "{}"),
		);
	let pull = event.pull_request as { number?: number } | undefined;
	return {
		api: env.GITHUB_API_URL ?? "https://api.github.com",
		repo,
		pr: typeof pull?.number === "number" ? pull.number : undefined,
		action: typeof event.action === "string" ? event.action : undefined,
		token: env.INPUT_GITHUB_TOKEN ?? env.GITHUB_TOKEN ?? "",
	};
}

/**
 * A GitHub Actions OIDC token for `audience`. Needs `permissions: id-token:
 * write`.
 *
 * @example
 * 	let jwt = await github.oidc(process.env, "https://api.cryosleep.dev");
 */
export async function oidc(
	env: Record<string, string | undefined>,
	audience: string,
): Promise<string> {
	let url = env.ACTIONS_ID_TOKEN_REQUEST_URL;
	let bearer = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
	if (!url || !bearer)
		throw new Error(
			"No OIDC token available; add `permissions: id-token: write` to the job",
		);
	let res = await fetch(`${url}&audience=${encodeURIComponent(audience)}`, {
		headers: { authorization: `bearer ${bearer}` },
	});
	if (!res.ok)
		throw new Error(`GitHub refused the OIDC token request (${res.status})`);
	let body: { value?: string } = await res.json();
	if (!body.value) throw new Error("GitHub returned no OIDC token");
	return body.value;
}

/**
 * Writes `body` as the pull request's preflight comment, editing the earlier
 * one when there is one.
 *
 * @example
 * 	await github.comment(ctx, "Run this PR: https://...");
 */
export async function comment(ctx: Context, body: string): Promise<void> {
	if (!ctx.pr || !ctx.token) return;
	let headers = {
		authorization: `Bearer ${ctx.token}`,
		accept: "application/vnd.github+json",
		"content-type": "application/json",
		"user-agent": "cryosleep-preflight",
	};
	let text = `${MARKER}\n${body}`;
	let list = await fetch(
		`${ctx.api}/repos/${ctx.repo}/issues/${ctx.pr}/comments?per_page=100`,
		{ headers },
	);
	let found = list.ok
		? ((await list.json()) as { id: number; body?: string }[]).find((c) =>
				c.body?.startsWith(MARKER),
			)
		: undefined;
	let res = found
		? await fetch(`${ctx.api}/repos/${ctx.repo}/issues/comments/${found.id}`, {
				method: "PATCH",
				headers,
				body: JSON.stringify({ body: text }),
			})
		: await fetch(`${ctx.api}/repos/${ctx.repo}/issues/${ctx.pr}/comments`, {
				method: "POST",
				headers,
				body: JSON.stringify({ body: text }),
			});
	if (!res.ok)
		throw new Error(
			`Could not comment on #${ctx.pr} (${res.status}); give the job \`pull-requests: write\``,
		);
}
