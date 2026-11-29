/// <reference types="vite/client" />

type ImportMetaEnv = {
	readonly VITE_API: string;
	readonly VITE_TCP: string;
	readonly VITE_ANALYTICS?: string;
	readonly VITE_TURNSTILE_SITE?: string;
};
