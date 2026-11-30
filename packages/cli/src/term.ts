import * as filter from "./filter";

import type { Pty } from "unkernel";

/**
 * Connects the current terminal to `pty` until the program in it ends. Ctrl-]
 * detaches.
 *
 * @example
 * 	let end = await term.attach(pty);
 */
export async function attach(pty: Pty): Promise<"ended" | "detached"> {
	let stdin = process.stdin;
	let raw = stdin.isTTY;
	let resize = () =>
		pty.resize(process.stdout.columns || 80, process.stdout.rows || 24);
	resize();
	process.stdout.on("resize", resize);
	if (raw) stdin.setRawMode(true);
	stdin.resume();
	let { promise: detached, resolve: detach } =
		Promise.withResolvers<"detached">();
	let onData = (chunk: Buffer) => {
		if (chunk.includes(0x1d)) return detach("detached");
		void pty.write(new Uint8Array(chunk));
	};
	stdin.on("data", onData);
	let clean = filter.create();
	let reader = pty.output.getReader();
	void (async () => {
		for (let r = await reader.read(); !r.done; r = await reader.read())
			process.stdout.write(clean(r.value));
	})().catch(() => {});
	let result = await Promise.race([
		pty.ended.then(() => "ended" as const),
		detached,
	]);
	stdin.off("data", onData);
	process.stdout.off("resize", resize);
	if (raw) stdin.setRawMode(false);
	stdin.pause();
	reader.releaseLock();
	return result;
}
