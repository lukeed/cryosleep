import { Extension } from "./packet";

import type { Packet } from "./packet";

/** The one signature algorithm the key extension defines. */
export const ED25519 = 0b0000_0001;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });

export type Credentials = { user: string; password: string };

export type Signed = {
	user: string;
	algorithm: number;
	/** SHA-256 of the raw public key. */
	hash: Uint8Array;
	signature: Uint8Array;
};

export type Challenge = {
	required: boolean;
	algorithms: number;
	challenge: Uint8Array;
};

function text(bytes: Uint8Array): string | undefined {
	try {
		return decoder.decode(bytes);
	} catch {
		return;
	}
}

function named(user: string, rest: Uint8Array): Uint8Array {
	let name = encoder.encode(user);
	if (name.length > 255)
		throw new RangeError("The user name is over 255 bytes");
	let out = new Uint8Array(1 + name.length + rest.length);
	out[0] = name.length;
	out.set(name, 1);
	out.set(rest, 1 + name.length);
	return out;
}

/** The extensions of an INFO by id; a repeated id keeps its first entry. */
export function index(list: Packet.Extension[]): Map<number, Uint8Array> {
	let out = new Map<number, Uint8Array>();
	for (let e of list) if (!out.has(e.id)) out.set(e.id, e.data);
	return out;
}

/** The server's password entry: whether a password is required. */
export function password(required: boolean): Packet.Extension {
	return { id: Extension.Password, data: Uint8Array.of(required ? 1 : 0) };
}

/** The client's password entry. */
export function credentials(c: Credentials): Packet.Extension {
	return {
		id: Extension.Password,
		data: named(c.user, encoder.encode(c.password)),
	};
}

export function readCredentials(data: Uint8Array): Credentials | undefined {
	let size = data[0];
	if (size === undefined || 1 + size > data.length) return;
	let user = text(data.subarray(1, 1 + size));
	let pass = text(data.subarray(1 + size));
	if (user === undefined || pass === undefined) return;
	return { user, password: pass };
}

/**
 * The server's key entry: whether a key is required, the algorithms it takes,
 * and the challenge to sign.
 */
export function challenge(c: Challenge): Packet.Extension {
	let data = new Uint8Array(2 + c.challenge.length);
	data[0] = c.required ? 1 : 0;
	data[1] = c.algorithms;
	data.set(c.challenge, 2);
	return { id: Extension.Key, data };
}

export function readChallenge(data: Uint8Array): Challenge | undefined {
	if (data.length < 2) return;
	return {
		required: data[0] === 1,
		algorithms: data[1]!,
		challenge: data.subarray(2),
	};
}

/** The client's key entry. */
export function signed(s: Signed): Packet.Extension {
	if (s.hash.length !== 32)
		throw new RangeError("The key hash must be 32 bytes");
	let rest = new Uint8Array(1 + 32 + s.signature.length);
	rest[0] = s.algorithm;
	rest.set(s.hash, 1);
	rest.set(s.signature, 33);
	return { id: Extension.Key, data: named(s.user, rest) };
}

export function readSigned(data: Uint8Array): Signed | undefined {
	let size = data[0];
	if (size === undefined || 1 + size + 33 > data.length) return;
	let user = text(data.subarray(1, 1 + size));
	if (user === undefined) return;
	let at = 1 + size;
	return {
		user,
		algorithm: data[at]!,
		hash: data.subarray(at + 1, at + 33),
		signature: data.subarray(at + 33),
	};
}

/** The server's message of the day. */
export function motd(message: string): Packet.Extension {
	return { id: Extension.Motd, data: encoder.encode(message) };
}

export function readMotd(data: Uint8Array): string | undefined {
	return text(data);
}

/**
 * An entry with no metadata: UDP, stream confirmation, or the client's MOTD
 * acknowledgement.
 */
export function flag(id: number): Packet.Extension {
	return { id, data: new Uint8Array(0) };
}
