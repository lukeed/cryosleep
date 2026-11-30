import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

type Saved = { api: string; refresh: string };

function file(): string {
	return join(
		process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
		"cryosleep",
		"auth.json",
	);
}

async function load(): Promise<Saved | undefined> {
	try {
		return JSON.parse(await readFile(file(), "utf8"));
	} catch {
		return;
	}
}

async function save(saved: Saved): Promise<void> {
	await mkdir(dirname(file()), { recursive: true, mode: 0o700 });
	await writeFile(file(), JSON.stringify(saved), { mode: 0o600 });
}

/**
 * A fresh access token from the saved refresh token, or `undefined` when signed
 * out. Rotates the saved token.
 *
 * @example
 * 	let t = await auth.token(api);
 */
export async function token(api: string): Promise<string | undefined> {
	let saved = await load();
	if (!saved || saved.api !== api) return;
	let res = await fetch(`${api}/auth/refresh`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ refresh: saved.refresh }),
	});
	if (res.status !== 200) return;
	let body: { access: string; refresh: string } = await res.json();
	await save({ api, refresh: body.refresh });
	return body.access;
}

/**
 * Signs in with GitHub's device flow and keeps a refresh token in
 * ~/.config/cryosleep.
 *
 * @example
 * 	await auth.login(api, console.log);
 */
export async function login(
	api: string,
	say: (line: string) => void,
): Promise<string> {
	let config: { github_client_id?: string } = await (
		await fetch(`${api}/auth/config`)
	).json();
	let clientId = config.github_client_id;
	if (!clientId)
		throw new Error("This cryosleep server has no GitHub sign-in configured");
	let start = await fetch("https://github.com/login/device/code", {
		method: "POST",
		headers: { accept: "application/json", "content-type": "application/json" },
		body: JSON.stringify({ client_id: clientId, scope: "read:user" }),
	});
	let device: {
		device_code: string;
		user_code: string;
		verification_uri: string;
		interval: number;
	} = await start.json();
	say(`Open ${device.verification_uri} and enter ${device.user_code}`);
	let wait = device.interval * 1000;
	for (;;) {
		await new Promise((r) => setTimeout(r, wait));
		let res = await fetch("https://github.com/login/oauth/access_token", {
			method: "POST",
			headers: {
				accept: "application/json",
				"content-type": "application/json",
			},
			body: JSON.stringify({
				client_id: clientId,
				device_code: device.device_code,
				grant_type: "urn:ietf:params:oauth:grant-type:device_code",
			}),
		});
		let body: { access_token?: string; error?: string; interval?: number } =
			await res.json();
		if (body.error === "authorization_pending") continue;
		if (body.error === "slow_down") {
			wait = (body.interval ?? device.interval + 5) * 1000;
			continue;
		}
		if (!body.access_token)
			throw new Error(`GitHub sign-in failed: ${body.error ?? res.status}`);
		let pair = await fetch(`${api}/auth/token`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ github_token: body.access_token }),
		});
		if (!pair.ok)
			throw new Error(`cryosleep did not accept the sign-in (${pair.status})`);
		let tokens: { refresh: string } = await pair.json();
		await save({ api, refresh: tokens.refresh });
		return file();
	}
}

/** Forgets the saved sign-in. */
export async function logout(): Promise<void> {
	await rm(file(), { force: true });
}
