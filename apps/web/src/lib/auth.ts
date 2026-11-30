import { createSignal } from "solid-js";

import * as analytics from "./analytics";
import { API } from "./config";

export type User = { login: string; plan: string };

const RETURN = "cryosleep:return-hash";
const SIGNING_IN = "cryosleep:signing-in";
const [user, setUser] = createSignal<User | undefined>();
let access: { token: string; until: number } | undefined;

export { user };

/**
 * Swaps the refresh cookie for a short-lived access token, kept only in memory.
 *
 * @example
 * 	await auth.refresh();
 */
export async function refresh(): Promise<string | undefined> {
	let res = await fetch(`${API}/auth/refresh`, {
		method: "POST",
		credentials: "include",
	}).catch(() => undefined);
	if (!res?.ok || res.status === 204) {
		access = undefined;
		setUser(undefined);
		return;
	}
	let body: { access: string; expires: number; user: User } = await res.json();
	access = { token: body.access, until: Date.now() + body.expires * 1000 };
	setUser(body.user);
	if (sessionStorage.getItem(SIGNING_IN)) {
		sessionStorage.removeItem(SIGNING_IN);
		analytics.track("login");
	}
	return body.access;
}

/**
 * A valid access token when signed in, renewed shortly before it expires.
 *
 * @example
 * 	let t = await auth.token();
 */
export async function token(): Promise<string | undefined> {
	if (access && access.until > Date.now() + 30_000) return access.token;
	return refresh();
}

/**
 * Signs in with GitHub and comes back here. The URL fragment (a pod or room
 * key) never goes to the server, so it waits in sessionStorage.
 *
 * @example
 * 	auth.signIn();
 */
export function signIn(): void {
	if (location.hash) sessionStorage.setItem(RETURN, location.hash);
	sessionStorage.setItem(SIGNING_IN, "1");
	location.href = `${API}/auth/github?return=${encodeURIComponent(location.pathname)}`;
}

export async function signOut(): Promise<void> {
	await fetch(`${API}/auth/logout`, {
		method: "POST",
		credentials: "include",
	}).catch(() => undefined);
	access = undefined;
	setUser(undefined);
}

/** Puts back the fragment saved before a sign-in round trip. */
export function restoreHash(): void {
	let saved = sessionStorage.getItem(RETURN);
	sessionStorage.removeItem(RETURN);
	if (saved && !location.hash)
		history.replaceState(
			null,
			"",
			`${location.pathname}${location.search}${saved}`,
		);
}
