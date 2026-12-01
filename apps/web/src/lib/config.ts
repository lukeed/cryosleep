export const API = import.meta.env.VITE_API;
/** The Wisp server that gives signed-in users' machines TCP. */
export const TCP = import.meta.env.VITE_TCP;
/** DNS over HTTPS for machines with a network. */
export const DOH = "https://cloudflare-dns.com/dns-query";
/** Cloudflare's always-pass test key unless a real one is configured. */
export const TURNSTILE_SITE =
	import.meta.env.VITE_TURNSTILE_SITE ?? "1x00000000000000000000AA";
export { default as KERNEL } from "unkernel/unkernel.wasm?url";

/**
 * Distros this site serves itself, from /distros/<unkernel
 * version>/<name>.erofs. A pod names one; its own URL is never fetched.
 */
export const DISTROS = ["alpine", "debian"] as const;
