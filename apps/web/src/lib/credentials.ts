import * as auth from "./auth";
import * as turnstile from "./turnstile";

/**
 * What the API takes to open a room or store a pod: a signed-in token, a passed
 * human check, or nothing (the free allowance).
 */
export type Credentials = { token: string } | { turnstile: string } | {};

/** An error from the API, with the `code` and details it sent. */
type Answered = Error & {
	status?: number;
	code?: string;
	details?: Record<string, unknown>;
};

function answered(err: unknown): Answered | undefined {
	return err instanceof Error ? (err as Answered) : undefined;
}

/**
 * `err` in words a person can act on: a daily limit says when it resets, here,
 * and whether signing in raises it.
 *
 * @example
 * 	toast("It did not move", { description: explain(err) });
 */
export function explain(err: unknown): string {
	let e = answered(err);
	if (!e) return String(err);
	if (e.code !== "limit") return e.message;
	let resets = e.details?.resets;
	let when =
		typeof resets === "string"
			? new Date(resets).toLocaleTimeString(undefined, {
					hour: "numeric",
					minute: "2-digit",
				})
			: undefined;
	return when ? `${e.message} It resets at ${when}.` : e.message;
}

/**
 * Runs `run` as the signed-in user, or else within the free allowance, and asks
 * for the human check in `check` only when the API wants one. Errors come out
 * as sentences (see `explain`).
 *
 * @example
 * 	let shared = await attempt(check, (creds) =>
 * 		blackbox.share(p, { ...creds }),
 * 	);
 */
export async function attempt<T>(
	check: HTMLElement,
	run: (credentials: Credentials) => Promise<T>,
	/** Called when the human check is about to show. */
	asking: () => void = () => {},
): Promise<T> {
	let token = await auth.token();
	try {
		if (token) return await run({ token });
		try {
			return await run({});
		} catch (err) {
			if (answered(err)?.code !== "check") throw err;
		}
		asking();
		return await run({ turnstile: await turnstile.challenge(check) });
	} catch (err) {
		throw new Error(explain(err), { cause: err });
	}
}
