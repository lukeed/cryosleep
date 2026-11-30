export type Env = {
	/** The API's database: the `usage` table holds TCP bytes per user and day. */
	DB: D1Database;
	WEB_ORIGIN: string;
	/** The issuer and audience of the API's access tokens. */
	API_ORIGIN: string;
	/** The API's HMAC key, to check access tokens without calling the API. */
	TOKEN_SECRET: string;
	/**
	 * "1" allows localhost origins, local destinations and any port, for local
	 * development only.
	 */
	LOCAL_DEV?: string;
};
