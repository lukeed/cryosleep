const ESC = 0x1b;
const BEL = 0x07;
const MAX = 4096;
const SAFE_OSC = new Set(["0", "1", "2", "8"]);

type State =
	"text" | "escape" | "csi" | "osc" | "osc-escape" | "string" | "string-escape";

/**
 * A streaming filter for guest output on its way to the person's terminal. It
 * keeps text, colors and cursor control, and drops what a hostile machine could
 * abuse: OSC other than titles and links (OSC 52 writes the clipboard), DCS,
 * APC, PM and SOS strings, and CSI `t` window reports that some terminals
 * answer with typed-in text.
 *
 * @example
 * 	let clean = filter.create();
 * 	process.stdout.write(clean(chunk));
 */
export function create(): (chunk: Uint8Array) => Uint8Array {
	let state: State = "text";
	let seq: number[] = [];
	let out: number[] = [];

	let osc = (end: number[]) => {
		let kind = String.fromCharCode(...seq.slice(2)).split(";", 1)[0] ?? "";
		if (SAFE_OSC.has(kind)) out.push(...seq, ...end);
	};

	let step = (b: number): void => {
		switch (state) {
			case "text":
				if (b === ESC) {
					state = "escape";
					seq = [b];
				} else out.push(b);
				return;
			case "escape":
				seq.push(b);
				if (b === 0x5b) state = "csi";
				else if (b === 0x5d) state = "osc";
				else if (b === 0x50 || b === 0x5f || b === 0x5e || b === 0x58)
					state = "string";
				else {
					out.push(...seq);
					state = "text";
				}
				return;
			case "csi":
				seq.push(b);
				if (b >= 0x40 && b <= 0x7e) {
					if (b !== 0x74) out.push(...seq);
					state = "text";
				} else if (seq.length > MAX) state = "text";
				return;
			case "osc":
				if (b === BEL) {
					osc([BEL]);
					state = "text";
				} else if (b === ESC) state = "osc-escape";
				else if (seq.length < MAX) seq.push(b);
				return;
			case "osc-escape":
				if (b === 0x5c) {
					osc([ESC, 0x5c]);
					state = "text";
					return;
				}
				state = "escape";
				seq = [ESC];
				return step(b);
			case "string":
				if (b === ESC) state = "string-escape";
				else if (b === BEL) state = "text";
				return;
			case "string-escape":
				state = b === 0x5c ? "text" : "string";
				return;
		}
	};

	return (chunk) => {
		out = [];
		for (let b of chunk) step(b);
		return Uint8Array.from(out);
	};
}
