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

/**
 * A fresh Turnstile token for an anonymous upload, from a widget rendered into `el`.
 * @example let t = await turnstile.challenge(div);
 */
export async function challenge(el: HTMLElement): Promise<string> {
	let api = await load();
	return new Promise((resolve, reject) => {
		let id = api.render(el, {
			sitekey: TURNSTILE_SITE,
			theme: "dark",
			size: "flexible",
			appearance: "interaction-only",
			callback(token: string) {
				resolve(token);
				setTimeout(() => api.remove(id), 0);
			},
			"error-callback": () => reject(new Error("The Turnstile check failed")),
		});
	});
}
