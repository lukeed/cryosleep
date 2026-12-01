import * as frame from "./frame";
import { Kind } from "./frame";

import type { Pty } from "unkernel";
import type { Channel } from "./channel";
import type { Session } from "./types";

/**
 * What the host needs from a machine: unkernel's KernelInstance or
 * WorkerKernel.
 */
export type Machine = {
	spawn(
		file?: string,
		args?: readonly string[],
		opts?: { cols?: number; rows?: number; detachable?: boolean },
	): Promise<Pty>;
	attach(
		session: string,
		opts?: { cols?: number; rows?: number; replay?: boolean },
	): Promise<Pty>;
};

export type Options = {
	/**
	 * Bytes of output kept per session for viewers who join later. @default
	 * 262144
	 */
	scrollback?: number;
	/** The most sessions at once. @default 9 */
	limit?: number;
	/**
	 * How long after a viewer's last key they still count as typing, in ms. @default
	 * 1500
	 */
	typing?: number;
};

export type Host = {
	/** Serves one viewer over `channel` until it closes. */
	join(channel: Channel): void;
	/**
	 * Takes over detachable sessions that already run in the guest, as after a
	 * restore.
	 */
	adopt(ids: string[]): Promise<void>;
	sessions(): Session[];
	/**
	 * Stops sharing and closes every channel. The sessions keep running in the
	 * guest, so another host can adopt them.
	 */
	close(): Promise<void>;
};

type Outgoing =
	| { type: "frame"; message: Uint8Array }
	| { type: "data"; stream: number; parts: Uint8Array[]; size: number }
	| { type: "refresh"; stream: number };

type Viewer = {
	channel: Channel;
	name: string;
	streams: Map<number, Shared>;
	sizes: Map<Shared, { cols: number; rows: number }>;
	outbox: Outgoing[];
	queued: number;
	stale: Set<number>;
	pumping: boolean;
};

const FRAME = 64 * 1024;
const RESET = new Uint8Array([0x1b, 0x63]);

type Shared = {
	id: string;
	title: string;
	pty: Pty;
	scrollback: Uint8Array[];
	kept: number;
	viewers: Map<Viewer, number>;
	/** Who typed last, while they still count as typing. */
	typing: string | undefined;
	/**
	 * Adopted after a restore, and nobody has typed since: its output so far is
	 * the replay of old output, and its terminal questions were answered long
	 * ago.
	 */
	fresh: boolean;
	pause: ReturnType<typeof setTimeout> | undefined;
};

const ESC = 0x1b;
const BEL = 0x07;

/**
 * The length of the terminal query at `i` (cursor position, status, device
 * attributes, a color), or 0. A terminal answers each one as typed input.
 */
function query(b: Uint8Array, i: number): number {
	if (b[i] !== ESC) return 0;
	if (b[i + 1] === 0x5b) {
		let j = i + 2;
		if (b[j] === 0x3f || b[j] === 0x3e) j++;
		while (b[j]! >= 0x30 && b[j]! <= 0x39) j++;
		return b[j] === 0x6e || b[j] === 0x63 ? j - i + 1 : 0;
	}
	if (b[i + 1] === 0x5d) {
		let j = i + 2;
		while (j < b.length && j - i < 32 && b[j] !== BEL && b[j] !== ESC) j++;
		if (b[j - 1] !== 0x3f || b[j - 2] !== 0x3b) return 0;
		if (b[j] === BEL) return j - i + 1;
		if (b[j] === ESC && b[j + 1] === 0x5c) return j - i + 2;
	}
	return 0;
}

/**
 * Scrollback as one buffer, without the queries in it: they were answered when
 * they were live, and a terminal replaying them would answer again, into the
 * program's input.
 */
function history(scrollback: Uint8Array[]): Uint8Array {
	let all = joined(
		scrollback,
		scrollback.reduce((n, c) => n + c.length, 0),
	);
	return without(all, query);
}

/**
 * The length of a terminal's answer at `i` (a cursor position, a status, device
 * attributes, a color), or 0. A terminal sends one for each question a program
 * asks.
 */
function answer(b: Uint8Array, i: number): number {
	if (b[i] !== ESC) return 0;
	if (b[i + 1] === 0x5b) {
		let j = i + 2;
		if (b[j] === 0x3f || b[j] === 0x3e) j++;
		while ((b[j]! >= 0x30 && b[j]! <= 0x39) || b[j] === 0x3b) j++;
		let end = b[j];
		return end === 0x52 || end === 0x6e || end === 0x63 ? j - i + 1 : 0;
	}
	if (b[i + 1] === 0x5d) {
		let j = i + 2;
		while (j < b.length && j - i < 64 && b[j] !== BEL && b[j] !== ESC) j++;
		if (b[j] === BEL) return j - i + 1;
		if (b[j] === ESC && b[j + 1] === 0x5c) return j - i + 2;
	}
	return 0;
}

/**
 * `bytes` with each cursor position report for row 1 written as row 01, which
 * means the same. busybox reads "ESC [ 1 ; 5 R" as the start of its Ctrl-Right
 * key ("ESC [ 1 ; 5 C"), then drops up to 10 bytes typed after it.
 */
function unambiguous(bytes: Uint8Array): Uint8Array {
	let out: number[] = [];
	for (let i = 0; i < bytes.length;) {
		let n = answer(bytes, i);
		let row1 =
			bytes[i + 1] === 0x5b && bytes[i + 2] === 0x31 && bytes[i + 3] === 0x3b;
		if (n && row1 && bytes[i + n - 1] === 0x52) {
			out.push(ESC, 0x5b, 0x30, ...bytes.subarray(i + 2, i + n));
			i += n;
		} else {
			out.push(bytes[i++]!);
		}
	}
	return Uint8Array.from(out);
}

/** `bytes` without the sequences `match` finds. */
function without(
	bytes: Uint8Array,
	match: (b: Uint8Array, i: number) => number,
): Uint8Array {
	let out = new Uint8Array(bytes.length);
	let n = 0;
	for (let i = 0; i < bytes.length;) {
		let skip = match(bytes, i);
		if (skip) i += skip;
		else out[n++] = bytes[i++]!;
	}
	return out.subarray(0, n);
}

function joined(parts: Uint8Array[], size: number): Uint8Array {
	if (parts.length === 1) return parts[0]!;
	let out = new Uint8Array(size);
	let at = 0;
	for (let part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

function isSize(v: Record<string, unknown>): boolean {
	return [v.cols, v.rows].every(
		(n) => typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 1000,
	);
}

function record(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

/**
 * Shares the terminals of `vm` with any number of viewers. Each session is one
 * guest pty; every viewer of it sees the same screen, and the size is the
 * smallest among them.
 *
 * @example
 * 	let h = intercom.host(vm);
 * 	h.join(channel);
 */
export function host(vm: Machine, options: Options = {}): Host {
	let { scrollback = 256 * 1024, limit = 9, typing = 1500 } = options;
	let streamsPerViewer = 16;
	let lag = Math.max(1024 * 1024, scrollback * 2);
	let shared = new Map<string, Shared>();
	let viewers = new Set<Viewer>();
	let counter = 0;
	let closed = false;

	let list = (): Session[] =>
		[...shared.values()].map((s) => ({
			id: s.id,
			title: s.title,
			cols: s.pty.cols,
			rows: s.pty.rows,
			viewers: s.viewers.size,
			crew: [...s.viewers.keys()].map((v) => v.name),
			typing: s.typing,
		}));

	/** Marks `name` as typing into `s`; tells everyone only when that changes. */
	let typed = (s: Shared, name: string) => {
		clearTimeout(s.pause);
		s.pause = setTimeout(() => {
			s.typing = undefined;
			broadcast();
		}, typing);
		if (s.typing === name) return;
		s.typing = name;
		broadcast();
	};

	let refresh = (v: Viewer, stream: number) => {
		v.stale.delete(stream);
		let s = v.streams.get(stream);
		if (!s) return;
		let past = history(s.scrollback);
		let first = joined(
			[RESET, past.subarray(0, FRAME - RESET.length)],
			Math.min(FRAME, RESET.length + past.length),
		);
		v.channel.send(frame.encode(Kind.Data, stream, first));
		for (let at = FRAME - RESET.length; at < past.length; at += FRAME)
			v.channel.send(
				frame.encode(Kind.Data, stream, past.subarray(at, at + FRAME)),
			);
	};

	let pump = async (v: Viewer) => {
		if (v.pumping) return;
		v.pumping = true;
		try {
			while (v.outbox.length) {
				await v.channel.drain?.();
				let next = v.outbox.shift();
				if (!next) break;
				if (next.type === "frame") v.channel.send(next.message);
				else if (next.type === "refresh") refresh(v, next.stream);
				else {
					v.queued -= next.size;
					v.channel.send(
						frame.encode(Kind.Data, next.stream, joined(next.parts, next.size)),
					);
				}
			}
		} finally {
			v.pumping = false;
		}
	};

	let post = (v: Viewer, message: Uint8Array) => {
		v.outbox.push({ type: "frame", message });
		void pump(v);
	};

	let behind = (v: Viewer) => {
		let kept: Outgoing[] = [];
		for (let o of v.outbox) {
			if (o.type !== "data") kept.push(o);
			else if (!v.stale.has(o.stream)) {
				v.stale.add(o.stream);
				kept.push({ type: "refresh", stream: o.stream });
			}
		}
		v.outbox = kept;
		v.queued = 0;
	};

	let emit = (v: Viewer, stream: number, chunk: Uint8Array) => {
		if (v.stale.has(stream)) return;
		let last = v.outbox.at(-1);
		if (
			last?.type === "data" &&
			last.stream === stream &&
			last.size + chunk.length <= FRAME
		) {
			last.parts.push(chunk);
			last.size += chunk.length;
		} else
			v.outbox.push({
				type: "data",
				stream,
				parts: [chunk],
				size: chunk.length,
			});
		v.queued += chunk.length;
		if (v.queued > lag) behind(v);
		void pump(v);
	};

	let broadcast = () => {
		for (let v of viewers) post(v, frame.encode(Kind.Sessions, 0, list()));
	};

	let fit = (s: Shared) => {
		let sizes = [...s.viewers.keys()]
			.map((v) => v.sizes.get(s))
			.filter((x) => x !== undefined);
		if (!sizes.length) return;
		let cols = Math.min(...sizes.map((x) => x.cols));
		let rows = Math.min(...sizes.map((x) => x.rows));
		if (cols !== s.pty.cols || rows !== s.pty.rows) s.pty.resize(cols, rows);
	};

	let keep = (s: Shared, chunk: Uint8Array) => {
		s.scrollback.push(chunk);
		s.kept += chunk.length;
		while (s.kept > scrollback && s.scrollback.length > 1)
			s.kept -= s.scrollback.shift()!.length;
	};

	let track = (pty: Pty, title: string, fresh = false): Shared => {
		let id = pty.sessionId ?? `pid-${pty.pid}`;
		let s: Shared = {
			id,
			title,
			pty,
			scrollback: [],
			kept: 0,
			viewers: new Map(),
			typing: undefined,
			pause: undefined,
			fresh,
		};
		shared.set(id, s);
		void (async () => {
			let reader = pty.output.getReader();
			for (let r = await reader.read(); !r.done; r = await reader.read()) {
				let chunk = s.fresh ? without(r.value, query) : r.value;
				keep(s, chunk);
				for (let [v, stream] of s.viewers) emit(v, stream, chunk);
			}
		})().catch(() => {});
		void pty.ended.then((end) => {
			if (closed) return;
			for (let [v, stream] of s.viewers) {
				post(v, frame.encode(Kind.Ended, stream, end));
				v.streams.delete(stream);
				v.sizes.delete(s);
			}
			clearTimeout(s.pause);
			shared.delete(id);
			broadcast();
		});
		return s;
	};

	let view = (v: Viewer, s: Shared, size: { cols: number; rows: number }) => {
		counter = (counter % 0xfffe) + 1;
		let stream = counter;
		v.streams.set(stream, s);
		v.sizes.set(s, size);
		s.viewers.set(v, stream);
		post(v, frame.encode(Kind.Opened, stream, { id: s.id, title: s.title }));
		let past = history(s.scrollback);
		for (let at = 0; at < past.length; at += FRAME)
			emit(v, stream, past.subarray(at, at + FRAME));
		fit(s);
		broadcast();
	};

	let leave = (v: Viewer, stream: number) => {
		let s = v.streams.get(stream);
		if (!s) return;
		v.streams.delete(stream);
		v.sizes.delete(s);
		s.viewers.delete(v);
		fit(s);
		broadcast();
	};

	let fail = (v: Viewer, message: string) =>
		post(v, frame.encode(Kind.Error, 0, { message }));

	let open = async (v: Viewer, body: Record<string, unknown>) => {
		if (v.streams.size >= streamsPerViewer)
			return fail(v, `at most ${streamsPerViewer} open sessions per viewer`);
		if (!isSize(body))
			return fail(v, "open needs whole-number cols and rows from 1 to 1000");
		let size = { cols: Number(body.cols), rows: Number(body.rows) };
		if (typeof body.session === "string") {
			let s = shared.get(body.session);
			if (!s) return fail(v, `no session ${body.session}`);
			return view(v, s, size);
		}
		if (shared.size >= limit) return fail(v, `at most ${limit} sessions`);
		let title =
			typeof body.title === "string"
				? body.title.slice(0, 80)
				: `shell ${shared.size + 1}`;
		try {
			var pty = await vm.spawn(undefined, undefined, {
				...size,
				detachable: true,
			});
		} catch (err) {
			return fail(v, err instanceof Error ? err.message : String(err));
		}
		view(v, track(pty, title), size);
	};

	let handle = async (v: Viewer, message: Uint8Array) => {
		let f = frame.decode(message);
		if (!f) return;
		if (f.kind === Kind.Data) {
			let s = v.streams.get(f.stream);
			if (!s) return;
			let keys = without(f.payload, answer);
			let answers = s.viewers.keys().next().value === v;
			if (keys.length) {
				s.fresh = false;
				typed(s, v.name);
			}
			let sent = answers ? unambiguous(f.payload) : keys;
			if (sent.length) await s.pty.write(sent);
			return;
		}
		let body = record(frame.json(f.payload));
		if (f.kind === Kind.Hello) {
			v.name =
				typeof body?.name === "string" ? body.name.slice(0, 40) : "guest";
			post(v, frame.encode(Kind.Welcome, 0, { sessions: list() }));
		} else if (f.kind === Kind.Open && body) await open(v, body);
		else if (f.kind === Kind.Resize && body && isSize(body)) {
			let s = v.streams.get(f.stream);
			if (!s) return;
			v.sizes.set(s, { cols: Number(body.cols), rows: Number(body.rows) });
			fit(s);
		} else if (f.kind === Kind.Leave) leave(v, f.stream);
	};

	return {
		join(channel) {
			let v: Viewer = {
				channel,
				name: "guest",
				streams: new Map(),
				sizes: new Map(),
				outbox: [],
				queued: 0,
				stale: new Set(),
				pumping: false,
			};
			viewers.add(v);
			let queue = Promise.resolve();
			channel.receive((m) => {
				queue = queue.then(() => handle(v, m)).catch(() => {});
			});
			void channel.closed.then(() => {
				viewers.delete(v);
				v.outbox = [];
				for (let stream of [...v.streams.keys()]) leave(v, stream);
			});
		},
		async adopt(ids) {
			for (let id of ids) {
				if (shared.has(id)) continue;
				let pty = await vm.attach(id, { replay: true });
				track(pty, `shell ${shared.size + 1}`, true);
			}
			broadcast();
		},
		sessions: list,
		async close() {
			closed = true;
			for (let v of viewers) v.channel.close();
			viewers.clear();
			shared.clear();
		},
	};
}
