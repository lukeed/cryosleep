import * as frame from "./frame";
import { Kind } from "./frame";

import type { Channel } from "./channel";
import type { Ended, Session } from "./types";

export type Term = {
	id: string;
	title: string;
	output: ReadableStream<Uint8Array>;
	write(data: Uint8Array | string): void;
	resize(cols: number, rows: number): void;
	/** Stops viewing; the session keeps running for others. */
	leave(): void;
	readonly ended: Promise<Ended>;
};

export type Client = {
	/** The name this viewer goes by. */
	name: string;
	sessions(): Session[];
	/** Calls `listener` whenever the list of sessions changes. */
	watch(listener: (sessions: Session[]) => void): void;
	/** Opens a new shell, or views `session` when given. */
	open(options: {
		cols: number;
		rows: number;
		session?: string;
		title?: string;
	}): Promise<Term>;
	close(): void;
	readonly closed: Promise<void>;
};

type Pending = {
	resolve(term: Term): void;
	reject(error: Error): void;
};

type Stream = {
	push(chunk: Uint8Array): void;
	end(result: Ended): void;
};

function isSessions(value: unknown): value is Session[] {
	return (
		Array.isArray(value) &&
		value.every(
			(s) =>
				typeof s === "object" &&
				s !== null &&
				typeof s.id === "string" &&
				typeof s.title === "string" &&
				typeof s.cols === "number" &&
				typeof s.rows === "number" &&
				typeof s.viewers === "number" &&
				Array.isArray(s.crew) &&
				s.crew.every((n: unknown) => typeof n === "string") &&
				(s.typing === undefined || typeof s.typing === "string"),
		)
	);
}

function field(value: unknown, key: string): unknown {
	return typeof value === "object" && value !== null && key in value
		? (value as Record<string, unknown>)[key]
		: undefined;
}

/**
 * Connects to a host over `channel` and resolves once the host has said hello.
 * Hello repeats until then, so a host that is still starting up gets it.
 *
 * @example
 * 	let c = await intercom.client(channel, { name: "luke" });
 * 	let t = await c.open({ cols: 80, rows: 24 });
 */
export function client(
	channel: Channel,
	options: { name?: string } = {},
): Promise<Client> {
	let list: Session[] = [];
	let listeners: ((sessions: Session[]) => void)[] = [];
	let pending: Pending[] = [];
	let streams = new Map<number, Stream>();
	let { promise: ready, resolve: welcome } = Promise.withResolvers<void>();
	let encoder = new TextEncoder();

	let update = (value: unknown) => {
		if (!isSessions(value)) return;
		list = value;
		for (let fn of listeners) fn(list);
	};

	let term = (stream: number, id: string, title: string): Term => {
		let { promise: ended, resolve: finish } = Promise.withResolvers<Ended>();
		let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
		let output = new ReadableStream<Uint8Array>({
			start(c) {
				controller = c;
			},
			cancel() {
				controller = undefined;
			},
		});
		let done = false;
		let end = (result: Ended) => {
			if (done) return;
			done = true;
			streams.delete(stream);
			controller?.close();
			finish(result);
		};
		streams.set(stream, { push: (chunk) => controller?.enqueue(chunk), end });
		return {
			id,
			title,
			output,
			ended,
			write(data) {
				if (!done)
					channel.send(
						frame.encode(
							Kind.Data,
							stream,
							typeof data === "string" ? encoder.encode(data) : data,
						),
					);
			},
			resize(cols, rows) {
				if (!done)
					channel.send(frame.encode(Kind.Resize, stream, { cols, rows }));
			},
			leave() {
				if (done) return;
				channel.send(frame.encode(Kind.Leave, stream));
				end({ type: "left" });
			},
		};
	};

	channel.receive((message) => {
		let f = frame.decode(message);
		if (!f) return;
		if (f.kind === Kind.Data) return streams.get(f.stream)?.push(f.payload);
		let body = frame.json(f.payload);
		if (f.kind === Kind.Welcome) {
			update(field(body, "sessions"));
			welcome();
		} else if (f.kind === Kind.Sessions) update(body);
		else if (f.kind === Kind.Opened) {
			let id = field(body, "id");
			let title = field(body, "title");
			let next = pending.shift();
			if (next && typeof id === "string")
				next.resolve(
					term(f.stream, id, typeof title === "string" ? title : id),
				);
		} else if (f.kind === Kind.Ended) {
			let type = field(body, "type");
			let end: Ended =
				type === "exit"
					? { type: "exit", code: Number(field(body, "code")) }
					: type === "signal"
						? {
								type: "signal",
								signal: Number(field(body, "signal")),
								coreDumped: field(body, "coreDumped") === true,
							}
						: { type: "lost" };
			streams.get(f.stream)?.end(end);
		} else if (f.kind === Kind.Error) {
			let message = field(body, "message");
			pending
				.shift()
				?.reject(
					new Error(typeof message === "string" ? message : "intercom error"),
				);
		}
	});

	void channel.closed.then(() => {
		for (let s of [...streams.values()]) s.end({ type: "lost" });
		for (let p of pending.splice(0)) p.reject(new Error("channel closed"));
	});

	let hello = () =>
		channel.send(
			frame.encode(Kind.Hello, 0, { name: options.name ?? "guest" }),
		);
	let again = setInterval(hello, 500);
	void ready.then(() => clearInterval(again));
	void channel.closed.then(() => clearInterval(again));
	hello();

	let api: Client = {
		name: options.name ?? "guest",
		sessions: () => list,
		watch(listener) {
			listeners.push(listener);
		},
		open(opts) {
			let { promise, resolve, reject } = Promise.withResolvers<Term>();
			pending.push({ resolve, reject });
			channel.send(frame.encode(Kind.Open, 0, opts));
			return promise;
		},
		close: () => channel.close(),
		closed: channel.closed,
	};
	return ready.then(() => api);
}
