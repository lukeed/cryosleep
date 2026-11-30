const SALT = new TextEncoder().encode("cryosleep-bridge-v1");

export type Keys = {
	aead: CryptoKey;
	mac: CryptoKey;
};

/**
 * Keys only peers can know: derived from the room secret, which the server
 * never sees (it only sees a hash of it).
 *
 * @example
 * 	let keys = await crypt.derive(secret);
 */
export async function derive(secret: string): Promise<Keys> {
	let base = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		"HKDF",
		false,
		["deriveKey"],
	);
	let hkdf = (info: string) => ({
		name: "HKDF",
		hash: "SHA-256",
		salt: SALT,
		info: new TextEncoder().encode(info),
	});
	return {
		aead: await crypto.subtle.deriveKey(
			hkdf("relay"),
			base,
			{ name: "AES-GCM", length: 256 },
			false,
			["encrypt", "decrypt"],
		),
		mac: await crypto.subtle.deriveKey(
			hkdf("signal"),
			base,
			{ name: "HMAC", hash: "SHA-256", length: 256 },
			false,
			["sign", "verify"],
		),
	};
}

function aad(from: string, to: string, lane: number): Uint8Array<ArrayBuffer> {
	return new TextEncoder().encode(`${from}>${to}#${lane}`);
}

/**
 * Encrypts one relayed frame, bound to its sender, recipient and lane.
 *
 * @example
 * 	let wire = await crypt.seal(keys, me, peer, 0, bytes);
 */
export async function seal(
	keys: Keys,
	from: string,
	to: string,
	lane: number,
	data: Uint8Array,
): Promise<Uint8Array> {
	let iv = crypto.getRandomValues(new Uint8Array(12));
	let body = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: "AES-GCM", iv, additionalData: aad(from, to, lane) },
			keys.aead,
			data.slice(),
		),
	);
	let out = new Uint8Array(12 + body.length);
	out.set(iv);
	out.set(body, 12);
	return out;
}

/**
 * Decrypts a relayed frame, or `undefined` when it was forged, altered or meant
 * for another pair.
 *
 * @example
 * 	let bytes = await crypt.open(keys, peer, me, 0, wire);
 */
export async function open(
	keys: Keys,
	from: string,
	to: string,
	lane: number,
	wire: Uint8Array,
): Promise<Uint8Array | undefined> {
	if (wire.length < 28) return;
	try {
		let plain = await crypto.subtle.decrypt(
			{
				name: "AES-GCM",
				iv: wire.slice(0, 12),
				additionalData: aad(from, to, lane),
			},
			keys.aead,
			wire.slice(12),
		);
		return new Uint8Array(plain);
	} catch {
		return;
	}
}

function signed(
	from: string,
	to: string,
	payload: unknown,
): Uint8Array<ArrayBuffer> {
	return new TextEncoder().encode(JSON.stringify([from, to, payload]));
}

/**
 * A MAC over one signaling message (SDP or ICE), bound to its sender and
 * recipient.
 *
 * @example
 * 	let mac = await crypt.sign(keys, me, peer, { description });
 */
export async function sign(
	keys: Keys,
	from: string,
	to: string,
	payload: unknown,
): Promise<string> {
	let mac = new Uint8Array(
		await crypto.subtle.sign("HMAC", keys.mac, signed(from, to, payload)),
	);
	return btoa(String.fromCharCode(...mac));
}

/**
 * Whether `mac` proves a peer sent `payload` from `from` to `to`.
 *
 * @example
 * 	if (await crypt.check(keys, sender, me, data.payload, data.mac))
 * 		peer.signal(data.payload);
 */
export async function check(
	keys: Keys,
	from: string,
	to: string,
	payload: unknown,
	mac: unknown,
): Promise<boolean> {
	if (typeof mac !== "string") return false;
	try {
		var bytes = Uint8Array.from(atob(mac), (c) => c.charCodeAt(0));
	} catch {
		return false;
	}
	return crypto.subtle.verify(
		"HMAC",
		keys.mac,
		bytes,
		signed(from, to, payload),
	);
}

/**
 * Runs async work strictly in order, per key: frames must not overtake each
 * other while they are encrypted or decrypted.
 *
 * @example
 * 	let order = crypt.queue();
 * 	order("peer:0", () => send(frame));
 */
export function queue(): (
	key: string,
	work: () => Promise<void>,
) => Promise<void> {
	let tails = new Map<string, Promise<void>>();
	return (key, work) => {
		let next = (tails.get(key) ?? Promise.resolve()).then(work).catch(() => {});
		tails.set(key, next);
		return next;
	};
}
