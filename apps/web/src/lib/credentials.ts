import * as auth from "./auth";
import * as turnstile from "./turnstile";

/**
 * What the API takes to open a room or store a pod: a signed-in token, or a
 * passed human check.
 */
export type Credentials = { token: string } | { turnstile: string };

/**
 * The signed-in user's token, or else a human check shown in `check`.
 *
 * @example
 * 	let creds = await credentials(checkElement);
 */
export async function credentials(check: HTMLElement): Promise<Credentials> {
	let token = await auth.token();
	return token ? { token } : { turnstile: await turnstile.challenge(check) };
}
