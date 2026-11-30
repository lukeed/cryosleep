import type { Event, State } from "./net";

/**
 * One row of what a machine tried to reach: a host and port it connected to, or
 * a name it only looked up.
 */
export type Entry = {
	key: string;
	kind: "lookup" | "connect";
	what: string;
	state: State;
	times: number;
	bytes: number;
	at: number;
};

/**
 * What a machine's network may do, and what it tried. Turning it off cuts open
 * connections through `onOff`.
 */
export type Activity = {
	allowed(): boolean;
	setAllowed(on: boolean): void;
	record(event: Event): void;
	/**
	 * Newest first, as copies. A name that was looked up and connected to shows
	 * once, as its connection.
	 */
	entries(): Entry[];
	/** Calls `listener` after every change; returns a function that stops it. */
	watch(listener: () => void): () => void;
};

/**
 * An activity log for one machine, with network `allowed` at first.
 *
 * @example
 * 	let a = activity.create(false);
 * 	a.record({ type: "lookup", name: "example.com", state: "blocked" });
 */
export function create(
	allowed: boolean,
	onOff: () => void = () => {},
): Activity {
	let on = allowed;
	let rows = new Map<string, Entry>();
	let listeners = new Set<() => void>();
	let changed = () => {
		for (let fn of listeners) fn();
	};

	let row = (
		key: string,
		kind: Entry["kind"],
		what: string,
		state: State,
	): Entry => {
		let found = rows.get(key);
		if (found) return found;
		let made: Entry = { key, kind, what, state, times: 0, bytes: 0, at: 0 };
		rows.set(key, made);
		return made;
	};

	return {
		allowed: () => on,
		setAllowed(next) {
			if (next === on) return;
			on = next;
			if (!on) onOff();
			changed();
		},
		record(e) {
			if (e.type === "lookup") {
				let r = row(`lookup:${e.name}`, "lookup", e.name, e.state);
				r.state = e.state;
				r.times++;
				r.at = Date.now();
			} else {
				let what = `${e.name ?? e.host}:${e.port}`;
				let r = row(`connect:${what}`, "connect", what, "allowed");
				if (e.type === "bytes") r.bytes += e.bytes;
				else {
					r.state = e.state;
					r.times++;
					r.at = Date.now();
				}
			}
			changed();
		},
		entries() {
			let list = [...rows.values()];
			let reached = new Set(
				list
					.filter((r) => r.kind === "connect")
					.map((r) => r.what.replace(/:\d+$/, "")),
			);
			return list
				.filter((r) => r.kind === "connect" || !reached.has(r.what))
				.sort((a, b) => b.at - a.at)
				.map((r) => ({ ...r }));
		},
		watch(listener) {
			listeners.add(listener);
			return () => void listeners.delete(listener);
		},
	};
}
