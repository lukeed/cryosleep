/** Packet types. */
export const Kind = {
	Connect: 0x01,
	Data: 0x02,
	Continue: 0x03,
	Close: 0x04,
	Info: 0x05,
} as const;

export type Kind = (typeof Kind)[keyof typeof Kind];

/** Stream types in a CONNECT. */
export const Type = {
	Tcp: 0x01,
	Udp: 0x02,
} as const;

export type Type = (typeof Type)[keyof typeof Type];

/** Why a stream or a session closed. */
export const Reason = {
	Unknown: 0x01,
	Voluntary: 0x02,
	Network: 0x03,
	Incompatible: 0x04,
	Invalid: 0x41,
	Unreachable: 0x42,
	Timeout: 0x43,
	Refused: 0x44,
	Idle: 0x47,
	Blocked: 0x48,
	Throttled: 0x49,
	Client: 0x81,
	BadPassword: 0xc0,
	BadSignature: 0xc1,
	AuthRequired: 0xc2,
} as const;

export type Reason = (typeof Reason)[keyof typeof Reason];

/** Protocol extensions, by id. */
export const Extension = {
	Udp: 0x01,
	Password: 0x02,
	Key: 0x03,
	Motd: 0x04,
	Confirm: 0x05,
} as const;

export type Packet =
	Packet.Connect | Packet.Data | Packet.Continue | Packet.Close | Packet.Info;

export namespace Packet {
	export type Connect = {
		kind: typeof Kind.Connect;
		stream: number;
		type: Type;
		port: number;
		host: string;
	};
	export type Data = {
		kind: typeof Kind.Data;
		stream: number;
		data: Uint8Array;
	};
	export type Continue = {
		kind: typeof Kind.Continue;
		stream: number;
		/** Packets the receiver can still buffer for the stream. */
		buffer: number;
	};
	export type Close = {
		kind: typeof Kind.Close;
		stream: number;
		reason: number;
	};
	export type Info = {
		kind: typeof Kind.Info;
		stream: number;
		major: number;
		minor: number;
		extensions: Extension[];
	};
	/** One extension entry of an INFO: its id and its metadata. */
	export type Extension = { id: number; data: Uint8Array };
}

const HEADER = 5;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });

function frame(
	kind: Kind,
	stream: number,
	size: number,
): Uint8Array<ArrayBuffer> {
	let out = new Uint8Array(HEADER + size);
	out[0] = kind;
	new DataView(out.buffer).setUint32(1, stream, true);
	return out;
}

/**
 * The bytes of one packet: a type byte, a little-endian u32 stream id, then the
 * payload.
 *
 * @example
 * 	ws.send(
 * 		packet.encode({ kind: Kind.Close, stream: 7, reason: Reason.Voluntary }),
 * 	);
 */
export function encode(p: Packet): Uint8Array<ArrayBuffer> {
	switch (p.kind) {
		case Kind.Connect: {
			let host = encoder.encode(p.host);
			let out = frame(p.kind, p.stream, 3 + host.length);
			out[HEADER] = p.type;
			new DataView(out.buffer).setUint16(HEADER + 1, p.port, true);
			out.set(host, HEADER + 3);
			return out;
		}
		case Kind.Data: {
			let out = frame(p.kind, p.stream, p.data.length);
			out.set(p.data, HEADER);
			return out;
		}
		case Kind.Continue: {
			let out = frame(p.kind, p.stream, 4);
			new DataView(out.buffer).setUint32(HEADER, p.buffer, true);
			return out;
		}
		case Kind.Close: {
			let out = frame(p.kind, p.stream, 1);
			out[HEADER] = p.reason;
			return out;
		}
		case Kind.Info: {
			let size = p.extensions.reduce((n, e) => n + 5 + e.data.length, 2);
			let out = frame(p.kind, p.stream, size);
			let view = new DataView(out.buffer);
			out[HEADER] = p.major;
			out[HEADER + 1] = p.minor;
			let at = HEADER + 2;
			for (let e of p.extensions) {
				out[at] = e.id;
				view.setUint32(at + 1, e.data.length, true);
				out.set(e.data, at + 5);
				at += 5 + e.data.length;
			}
			return out;
		}
	}
}

/**
 * Reads one packet, or `undefined` when the bytes are not a valid one. Payload
 * views share `bytes`.
 *
 * @example
 * 	let p = packet.decode(new Uint8Array(event.data));
 */
export function decode(bytes: Uint8Array): Packet | undefined {
	if (bytes.length < HEADER) return;
	let view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let kind = bytes[0];
	let stream = view.getUint32(1, true);
	let body = bytes.subarray(HEADER);
	if (kind === Kind.Data) return { kind, stream, data: body };
	if (kind === Kind.Continue) {
		if (body.length !== 4) return;
		return { kind, stream, buffer: view.getUint32(HEADER, true) };
	}
	if (kind === Kind.Close) {
		if (body.length !== 1) return;
		return { kind, stream, reason: body[0]! };
	}
	if (kind === Kind.Connect) {
		let type = body[0];
		if (body.length < 4 || (type !== Type.Tcp && type !== Type.Udp)) return;
		try {
			var host = decoder.decode(body.subarray(3));
		} catch {
			return;
		}
		return { kind, stream, type, port: view.getUint16(HEADER + 1, true), host };
	}
	if (kind === Kind.Info) {
		if (body.length < 2) return;
		let extensions: Packet.Extension[] = [];
		for (let at = 2; at < body.length;) {
			if (at + 5 > body.length) return;
			let size = view.getUint32(HEADER + at + 1, true);
			if (at + 5 + size > body.length) return;
			extensions.push({
				id: body[at]!,
				data: body.subarray(at + 5, at + 5 + size),
			});
			at += 5 + size;
		}
		return { kind, stream, major: body[0]!, minor: body[1]!, extensions };
	}
}
