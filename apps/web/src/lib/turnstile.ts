import { TURNSTILE_SITE } from "./config";

type Turnstile = {
	render(el: HTMLElement, options: Record<string, unknown>): string;
	remove(id: string): void;
};

let script: Promise<Turnstile> | undefined;

function load(): Promise<Turnstile> {
	script ??= new Promise((resolve, reject) => {
		let el = document.createElement("script");
		el.src =
			"https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
		el.async = true;
		el.onload = () => {
			let api = (globalThis as { turnstile?: Turnstile }).turnstile;
			if (api) resolve(api);
			else reject(new Error("Turnstile did not load"));
		};
		el.onerror = () => reject(new Error("Turnstile did not load"));
		document.head.append(el);
	});
	return script;
}

/** How long a person gets to finish the check, in ms. */
const LIMIT = 60_000;

/**
 * A fresh Turnstile token for an anonymous action, from a widget rendered into
 * `el`. While the person must act, `el` carries `data-asking`. Each call
 * renders a new widget and removes it when it ends; it fails after a minute
 * without an answer.
 *
 * @example
 * 	let t = await turnstile.challenge(div);
 */
export async function challenge(el: HTMLElement): Promise<string> {
	let api = await load();
	let host = document.createElement("div");
	el.append(host);
	return new Promise((resolve, reject) => {
		let id: string | undefined;
		let end = (finish: () => void) => {
			clearTimeout(timer);
			delete el.dataset.asking;
			if (id !== undefined) api.remove(id);
			host.remove();
			finish();
		};
		let fail = (message: string) => end(() => reject(new Error(message)));
		let timer = setTimeout(
			() => fail("The check that you are a person took too long. Try again."),
			LIMIT,
		);
		id = api.render(host, {
			sitekey: TURNSTILE_SITE,
			theme: "dark",
			size: "flexible",
			appearance: "interaction-only",
			callback: (token: string) => end(() => resolve(token)),
			"error-callback": () =>
				fail(
					"We could not confirm that you are a person. Try again, or sign in.",
				),
			"expired-callback": () => fail("The check expired. Try again."),
			"before-interactive-callback": () => void (el.dataset.asking = ""),
			"after-interactive-callback": () => void delete el.dataset.asking,
		});
	});
}
