export const Kind = {
	Hello: 1,
	Welcome: 2,
	Open: 3,
	Opened: 4,
	Data: 5,
	Resize: 6,
	Leave: 7,
	Ended: 8,
	Sessions: 9,
	Error: 10,
} as const;

export type Kind = (typeof Kind)[keyof typeof Kind];

export type Frame = {
	kind: Kind;
	stream: number;
	payload: Uint8Array;
};

const KINDS: ReadonlySet<number> = new Set(Object.values(Kind));

function isKind(n: number): n is Kind {
	return KINDS.has(n);
}
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * One message: a kind byte, a 16-bit stream number, then the payload.
 *
 * @example
 * 	frame.encode(Kind.Data, 1, bytes);
 */
export function encode(
	kind: Kind,
	stream: number,
	payload: Uint8Array | unknown = new Uint8Array(0),
): Uint8Array {
	let body =
		payload instanceof Uint8Array
			? payload
			: encoder.encode(JSON.stringify(payload));
	let out = new Uint8Array(3 + body.length);
	out[0] = kind;
	out[1] = stream & 0xff;
	out[2] = (stream >> 8) & 0xff;
	out.set(body, 3);
	return out;
}

/**
 * Reads one message, or `undefined` when it is too short or of an unknown kind.
 *
 * @example
 * 	let f = frame.decode(message);
 */
export function decode(message: Uint8Array): Frame | undefined {
	let kind = message[0];
	if (message.length < 3 || kind === undefined || !isKind(kind)) return;
	return {
		kind,
		stream: message[1]! | (message[2]! << 8),
		payload: message.subarray(3),
	};
}

/**
 * The JSON payload of a control message, or `undefined` when it does not parse.
 *
 * @example
 * 	let body = frame.json(f.payload);
 */
export function json(payload: Uint8Array): unknown {
	try {
		return JSON.parse(decoder.decode(payload));
	} catch {
		return undefined;
	}
}
