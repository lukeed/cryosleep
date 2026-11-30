import * as http from "./http";

const MB = 1024 * 1024;
const GB = 1024 * MB;
const DAY = 86_400_000;

export type Plan = "anon" | "free" | "ci";

export type Limits = {
	podBytes: number;
	podsPerDay: number;
	bytesPerDay: number;
	/** How long a pod lives, in ms. */
	ttl: number;
	roomsPerDay: number;
	/** Bytes a machine may send and receive through tcp.cryosleep.dev, per day. */
	tcpPerDay: number;
};

export const LIMITS: Record<Plan, Limits> = {
	anon: {
		podBytes: 25 * MB,
		podsPerDay: 5,
		bytesPerDay: 125 * MB,
		ttl: DAY,
		roomsPerDay: 5,
		tcpPerDay: 0,
	},
	free: {
		podBytes: 256 * MB,
		podsPerDay: 50,
		bytesPerDay: 2 * GB,
		ttl: 30 * DAY,
		roomsPerDay: 50,
		tcpPerDay: 1 * GB,
	},
	ci: {
		podBytes: 256 * MB,
		podsPerDay: 200,
		bytesPerDay: 10 * GB,
		ttl: 30 * DAY,
		roomsPerDay: 0,
		tcpPerDay: 0,
	},
};

/**
 * What a visitor may do each day with no sign-in and no human check, per
 * address. Past it they pass the check, then the anon plan's limits apply.
 */
export const FREE = { rooms: 10, pods: 5 };

/** When the daily quotas reset: the next midnight UTC. */
export function resets(now = Date.now()): string {
	let next = new Date(now);
	next.setUTCHours(24, 0, 0, 0);
	return next.toISOString();
}

/**
 * A 428 that asks the caller to pass the human check: the free allowance is
 * used up.
 */
export function check(what: string): never {
	http.fail(
		428,
		`Today's free ${what} are used up. Pass a quick human check for more.`,
		{ code: "check" },
	);
}

/**
 * A 429 for a daily limit, with what clients need to explain it: the limit,
 * when it resets, and whether signing in raises it.
 */
export function exceeded(what: string, limit: number, plan: Plan): never {
	let more =
		plan === "anon"
			? LIMITS.free[what === "rooms" ? "roomsPerDay" : "podsPerDay"]
			: 0;
	http.fail(
		429,
		more
			? `You reached today's limit of ${limit} ${what}. Sign in for ${more} a day.`
			: `You reached today's limit of ${limit} ${what}.`,
		{ code: "limit", what, limit, resets: resets(), signIn: more > 0 },
	);
}

/** Every anonymous upload together, per day: a circuit breaker for abuse. */
export const ANON_BUDGET = { count: 2000, bytes: 10 * GB };

/**
 * Every CI upload together, per day: anyone can make repositories, so a
 * per-repository quota alone has no ceiling.
 */
export const CI_BUDGET = { count: 20_000, bytes: 500 * GB };

/**
 * Every machine's traffic through tcp.cryosleep.dev together, per day: a
 * circuit breaker for abuse.
 */
export const TCP_BUDGET = 200 * GB;

/** All repositories of one GitHub owner, per day. */
export const OWNER_BUDGET = { count: 1000, bytes: 50 * GB };

export type Quota = {
	key: string;
	count: number;
	bytes: number;
};

/**
 * The UTC day a quota counts in.
 *
 * @example
 * 	limits.today(); // "2026-11-28"
 */
export function today(now = Date.now()): string {
	return new Date(now).toISOString().slice(0, 10);
}

function charge(
	db: D1Database,
	day: string,
	quota: Quota,
	bytes: number,
): D1PreparedStatement {
	return db
		.prepare(
			`INSERT INTO usage (key, day, count, bytes) VALUES (?1, ?2, 1, ?3)
			ON CONFLICT (key, day) DO UPDATE SET count = count + 1, bytes = bytes + excluded.bytes
			WHERE count + 1 <= ?4 AND bytes + excluded.bytes <= ?5
			RETURNING count`,
		)
		.bind(quota.key, day, bytes, quota.count, quota.bytes);
}

function refund(
	db: D1Database,
	day: string,
	key: string,
	bytes: number,
): D1PreparedStatement {
	return db
		.prepare(
			"UPDATE usage SET count = count - 1, bytes = bytes - ?3 WHERE key = ?1 AND day = ?2",
		)
		.bind(key, day, bytes);
}

/**
 * Counts one use of `bytes` against every quota, or none when any is full.
 * Returns the key that was full. One round trip when none is.
 *
 * @example
 * 	let full = await limits.take(env.DB, [{ key: "ip:1.2.3.4", count: 5, bytes: 125e6 }], size);
 */
export async function take(
	db: D1Database,
	quotas: Quota[],
	bytes: number,
	now = Date.now(),
): Promise<string | undefined> {
	let day = today(now);
	let never = quotas.find((q) => q.count < 1 || bytes > q.bytes);
	if (never) return never.key;
	if (!quotas.length) return;
	let results = await db.batch(quotas.map((q) => charge(db, day, q, bytes)));
	let taken = quotas.map((_, i) => (results[i]?.results.length ?? 0) > 0);
	let full = quotas.find((_, i) => !taken[i]);
	if (!full) return;
	let back = quotas.filter((_, i) => taken[i]);
	if (back.length)
		await db.batch(back.map((q) => refund(db, day, q.key, bytes)));
	return full.key;
}
