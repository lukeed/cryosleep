import { describe, expect, test } from "bun:test";

import * as filter from "./filter";

let enc = (s: string) => new TextEncoder().encode(s);
let dec = (b: Uint8Array) => new TextDecoder().decode(b);
let run = (...chunks: string[]) => {
	let clean = filter.create();
	return chunks.map((c) => dec(clean(enc(c)))).join("");
};

describe("filter", () => {
	test("keeps text, colors, cursor moves and UTF-8", () => {
		let s = "plain \x1b[1;31mred\x1b[0m \x1b[2J\x1b[H ünïcode ✓ \x1b[6n\x1b(B";
		expect(run(s)).toBe(s);
	});

	test("keeps window titles and links", () => {
		let s =
			"\x1b]0;my title\x07\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\";
		expect(run(s)).toBe(s);
	});

	test("drops clipboard writes and other OSC", () => {
		expect(run("a\x1b]52;c;ZXZpbA==\x07b")).toBe("ab");
		expect(run("a\x1b]52;c;ZXZpbA==\x1b\\b")).toBe("ab");
		expect(run("a\x1b]1337;File=x\x07b")).toBe("ab");
	});

	test("drops DCS, APC, PM and SOS strings", () => {
		expect(run('a\x1bP$q"p\x1b\\b')).toBe("ab");
		expect(run("a\x1b_payload\x1b\\b\x1b^pm\x1b\\c\x1bXsos\x1b\\d")).toBe(
			"abcd",
		);
	});

	test("drops window reports that answer with typed text", () => {
		expect(run("a\x1b[21tb\x1b[20tc\x1b[8;24;80td")).toBe("abcd");
	});

	test("works when sequences are split across chunks", () => {
		expect(run("a\x1b", "]52;c;", "ZXZp", "bA==\x07", "b\x1b[3", "1mred")).toBe(
			"ab\x1b[31mred",
		);
	});

	test("an escape inside an OSC starts a new sequence", () => {
		expect(run("\x1b]52;c;x\x1b[31mred")).toBe("\x1b[31mred");
	});
});
