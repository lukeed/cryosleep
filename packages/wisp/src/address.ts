/**
 * The 16 bytes of an IPv6 literal (with an IPv4 dotted tail or not), or
 * `undefined`.
 */
function v6(input: string): Uint8Array | undefined {
	let s = input
		.replace(/^\[|\]$/g, "")
		.replace(/%.*$/, "")
		.toLowerCase();
	if (!s.includes(":")) return;
	let last = s.lastIndexOf(":");
	let end = s.slice(last + 1);
	if (end.includes(".")) {
		let four = v4(end);
		if (!four) return;
		let hi = ((four[0]! << 8) | four[1]!).toString(16);
		let lo = ((four[2]! << 8) | four[3]!).toString(16);
		s = `${s.slice(0, last + 1)}${hi}:${lo}`;
	}
	let halves = s.split("::");
	if (halves.length > 2) return;
	let split = (part: string) => (part ? part.split(":") : []);
	let head = split(halves[0]!);
	let rest = halves.length === 2 ? split(halves[1]!) : [];
	let given = head.length + rest.length;
	if (halves.length === 1 ? given !== 8 : given > 7) return;
	let words = [...head, ...Array<string>(8 - given).fill("0"), ...rest];
	if (!words.every((w) => /^[0-9a-f]{1,4}$/.test(w))) return;
	let out = new Uint8Array(16);
	words.forEach((w, i) => {
		let n = parseInt(w, 16);
		out[i * 2] = n >> 8;
		out[i * 2 + 1] = n & 0xff;
	});
	return out;
}

/** The 4 bytes of a dotted IPv4 literal, or `undefined`. */
function v4(s: string): Uint8Array | undefined {
	let parts = s.split(".");
	if (parts.length !== 4 || parts.some((p) => !/^(0|[1-9]\d{0,2})$/.test(p)))
		return;
	if (parts.some((p) => Number(p) > 255)) return;
	return Uint8Array.from(parts, Number);
}

function public4(b: Uint8Array): boolean {
	let [a, c] = [b[0]!, b[1]!];
	return !(
		a === 0 ||
		a === 10 ||
		a === 127 ||
		a >= 224 ||
		(a === 100 && c >= 64 && c <= 127) ||
		(a === 169 && c === 254) ||
		(a === 172 && c >= 16 && c <= 31) ||
		(a === 192 && c === 168) ||
		(a === 192 && c === 0 && b[2] === 0) ||
		(a === 192 && c === 0 && b[2] === 2) ||
		(a === 198 && (c === 18 || c === 19)) ||
		(a === 198 && c === 51 && b[2] === 100) ||
		(a === 203 && c === 0 && b[2] === 113)
	);
}

/**
 * Whether an IP literal is a public internet address: not loopback, private,
 * link-local, shared, documentation, multicast or reserved. IPv4 inside IPv6
 * (mapped, NAT64) is judged as IPv4. Returns `undefined` for anything that is
 * not an IP literal.
 *
 * @example
 * 	address.isPublic("10.0.0.1"); // false
 */
export function isPublic(ip: string): boolean | undefined {
	let four = v4(ip);
	if (four) return public4(four);
	let b = v6(ip);
	if (!b) return;
	let zero = (from: number, to: number) =>
		b.subarray(from, to).every((x) => x === 0);
	if (zero(0, 10) && b[10] === 0xff && b[11] === 0xff)
		return public4(b.subarray(12));
	if (
		b[0] === 0x00 &&
		b[1] === 0x64 &&
		b[2] === 0xff &&
		b[3] === 0x9b &&
		zero(4, 12)
	)
		return public4(b.subarray(12));
	if (zero(0, 16) || (zero(0, 15) && b[15] === 1)) return false;
	if ((b[0]! & 0xfe) === 0xfc) return false;
	if (b[0] === 0xfe && (b[1]! & 0xc0) === 0x80) return false;
	if (b[0] === 0xff) return false;
	if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8)
		return false;
	if (b[0] === 0x01 && zero(1, 8)) return false;
	if (zero(0, 12)) return false;
	return true;
}

/**
 * Whether a host name is local by name alone: `localhost`, a `.localhost` name,
 * or a non-public IP literal.
 *
 * @example
 * 	address.isLocal("db.localhost"); // true
 */
export function isLocal(host: string): boolean {
	let name = host.toLowerCase().replace(/\.$/, "");
	if (name === "localhost" || name.endsWith(".localhost")) return true;
	return isPublic(name) === false;
}
