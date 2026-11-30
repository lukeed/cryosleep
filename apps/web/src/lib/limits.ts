import { toast } from "@ui-sdk/solid/toast";

import type { Room } from "@cryosleep/bridge";

/**
 * When a free room closes, as a time of day, or undefined for a room with no
 * end.
 */
export function closes(room: Room): string | undefined {
	let at = room.limits.closes;
	return at
		? new Date(at).toLocaleTimeString(undefined, {
				hour: "numeric",
				minute: "2-digit",
			})
		: undefined;
}

/**
 * Tells the person when `room` stops something for a limit (its relayed traffic
 * for the day), and when it closes their connection and why (a free room's hour
 * ended).
 *
 * @example
 * 	limits.watch(room);
 */
export function watch(room: Room, onClosed: () => void = () => {}): void {
	room.watch((e) => {
		if (e.t === "notice")
			toast("The room hit a limit", { description: e.message });
	});
	void room.closed.then((c) => {
		if (c.code < 4000) return;
		toast("The room closed", { description: c.reason });
		onClosed();
	});
}
