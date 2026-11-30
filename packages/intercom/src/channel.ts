/**
 * An ordered, reliable message pipe: a WebRTC data channel, a WebSocket, or
 * memory.
 */
export type Channel = {
	send(message: Uint8Array): void;
	/** Calls `listener` for each message, in order. Only one listener is kept. */
	receive(listener: (message: Uint8Array) => void): void;
	close(): void;
	readonly closed: Promise<void>;
	/**
	 * Resolves when the channel can take more without piling messages up in
	 * memory. Bulk senders await it between sends.
	 */
	drain?(): Promise<void>;
};

/**
 * Two connected in-memory channels, for tests and for a host that is also a
 * viewer.
 *
 * @example
 * 	let [a, b] = channel.pair();
 */
export function pair(): [Channel, Channel] {
	let make = () => {
		let listener: ((m: Uint8Array) => void) | undefined;
		let queue: Uint8Array[] = [];
		let { promise, resolve } = Promise.withResolvers<void>();
		let open = true;
		return {
			deliver(m: Uint8Array) {
				if (!open) return;
				if (listener) queueMicrotask(() => open && listener?.(m));
				else queue.push(m);
			},
			listen(fn: (m: Uint8Array) => void) {
				listener = fn;
				for (let m of queue.splice(0)) queueMicrotask(() => open && fn(m));
			},
			end() {
				open = false;
				resolve();
			},
			closed: promise,
		};
	};
	let a = make();
	let b = make();
	let side = (
		self: ReturnType<typeof make>,
		other: ReturnType<typeof make>,
	): Channel => ({
		send: (m) => other.deliver(m.slice()),
		receive: (fn) => self.listen(fn),
		close() {
			self.end();
			other.end();
		},
		closed: self.closed,
	});
	return [side(a, b), side(b, a)];
}
