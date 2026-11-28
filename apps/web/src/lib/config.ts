export const API = import.meta.env.VITE_API ?? "https://api.cryosleep.dev";
/** Cloudflare's always-pass test key unless a real one is configured. */
export const TURNSTILE_SITE =
	import.meta.env.VITE_TURNSTILE_SITE ?? "1x00000000000000000000AA";
export { default as KERNEL } from "unkernel/unkernel.wasm?url";
