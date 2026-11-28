import * as frame from "./frame";
import { Kind } from "./frame";

import type { Pty } from "unkernel";
import type { Channel } from "./channel";
import type { Session } from "./types";

/** What the host needs from a machine: unkernel's KernelInstance or WorkerKernel. */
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
	/** Bytes of output kept per session for viewers who join later. @default 262144 */
	scrollback?: number;
	/** The most sessions at once. @default 9 */
	limit?: number;
};

export type Host = {
	/** Serves one viewer over `channel` until it closes. */
	join(channel: Channel): void;
	/** Takes over detachable sessions that already run in the guest, as after a restore. */
	adopt(ids: string[]): Promise<void>;
	sessions(): Session[];
	/** Stops sharing and closes every channel. The sessions keep running in the guest, so another host can adopt them. */
	close(): Promise<void>;
};

type Viewer = {
	channel: Channel;
	name: string;
	streams: Map<number, Shared>;
	sizes: Map<Shared, { cols: number; rows: number }>;
};

type Shared = {
	id: string;
	title: string;
	pty: Pty;
	scrollback: Uint8Array[];
	kept: number;
	viewers: Map<Viewer, number>;
};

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
 * Shares the terminals of `vm` with any number of viewers. Each session is one guest pty; every viewer of it sees the same screen, and the size is the smallest among them.
 * @example let h = intercom.host(vm); h.join(channel);
 */
export function host(vm: Machine, options: Options = {}): Host {
	let { scrollback = 256 * 1024, limit = 9 } = options;
	let streamsPerViewer = 16;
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
		}));

	let broadcast = () => {
		for (let v of viewers)
			v.channel.send(frame.encode(Kind.Sessions, 0, list()));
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

	let track = (pty: Pty, title: string): Shared => {
		let id = pty.sessionId ?? `pid-${pty.pid}`;
		let s: Shared = {
			id,
			title,
			pty,
			scrollback: [],
			kept: 0,
			viewers: new Map(),
		};
		shared.set(id, s);
		void (async () => {
			let reader = pty.output.getReader();
			for (let r = await reader.read(); !r.done; r = await reader.read()) {
				keep(s, r.value);
				for (let [v, stream] of s.viewers)
					v.channel.send(frame.encode(Kind.Data, stream, r.value));
			}
		})().catch(() => {});
		void pty.ended.then((end) => {
			if (closed) return;
			for (let [v, stream] of s.viewers) {
				v.channel.send(frame.encode(Kind.Ended, stream, end));
				v.streams.delete(stream);
				v.sizes.delete(s);
			}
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
		v.channel.send(
			frame.encode(Kind.Opened, stream, { id: s.id, title: s.title }),
		);
		for (let chunk of s.scrollback)
			v.channel.send(frame.encode(Kind.Data, stream, chunk));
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
		v.channel.send(frame.encode(Kind.Error, 0, { message }));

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
			if (s) await s.pty.write(f.payload.slice());
			return;
		}
		let body = record(frame.json(f.payload));
		if (f.kind === Kind.Hello) {
			v.name =
				typeof body?.name === "string" ? body.name.slice(0, 40) : "guest";
			v.channel.send(frame.encode(Kind.Welcome, 0, { sessions: list() }));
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
			};
			viewers.add(v);
			let queue = Promise.resolve();
			channel.receive((m) => {
				queue = queue.then(() => handle(v, m)).catch(() => {});
			});
			void channel.closed.then(() => {
				viewers.delete(v);
				for (let stream of [...v.streams.keys()]) leave(v, stream);
			});
		},
		async adopt(ids) {
			for (let id of ids) {
				if (shared.has(id)) continue;
				let pty = await vm.attach(id, { replay: true });
				track(pty, `shell ${shared.size + 1}`);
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
