import type { Room } from "./room";

export type Env = {
	PODS: R2Bucket;
	DB: D1Database;
	ROOMS: DurableObjectNamespace<Room>;
	WEB_ORIGIN: string;
	API_ORIGIN: string;
	/**
	 * The "cryosleep.dev" GitHub App: sign-in (web and device flow) and, later,
	 * pull requests.
	 */
	GITHUB_CLIENT_ID: string;
	GITHUB_APP_ID?: string;
	/**
	 * The app's private key (PEM), to act as the app on repositories that install
	 * it.
	 */
	GITHUB_APP_KEY?: string;
	/** Signs the app's webhook deliveries. */
	GITHUB_WEBHOOK_SECRET?: string;
	GITHUB_CLIENT_SECRET: string;
	/** HMAC key for access, upload and OAuth state tokens. */
	TOKEN_SECRET: string;
	TURNSTILE_SECRET: string;
	/**
	 * Cloudflare Realtime TURN key; rooms work without it, on direct connections
	 * and the relay.
	 */
	TURN_KEY_ID?: string;
	TURN_KEY_TOKEN?: string;
	/** "1" lets any localhost origin call the API, for local development only. */
	LOCAL_DEV?: string;
};
