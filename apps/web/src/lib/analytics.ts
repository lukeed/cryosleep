import { crowne } from "crowne/browser";

/**
 * What people do, as crowne custom events. Props never carry a pod's id, link
 * or key.
 */
export type Event =
	| "thaw"
	| "share"
	| "invite"
	| "join"
	| "move"
	| "network:on"
	| "network:off"
	| "login";

export type Props = Record<string, string | number | boolean>;

/** The first-party path the web worker forwards to crowne. */
const ENDPOINT = "/e";

let client =
	import.meta.env.VITE_ANALYTICS === "1"
		? crowne({ endpoint: ENDPOINT })
		: undefined;

/**
 * Counts one event, when analytics is on for this build (`VITE_ANALYTICS=1`).
 *
 * @example
 * 	analytics.track("thaw", { from: "link", distro: "alpine" });
 */
export function track(name: Event, props?: Props): void {
	client?.track(name, props);
}
