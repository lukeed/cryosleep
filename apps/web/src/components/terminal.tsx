import { FitAddon } from "@xterm/addon-fit";
import { Terminal as Xterm } from "@xterm/xterm";
import { createEffect, onSettled } from "solid-js";

import type { Term } from "@cryosleep/intercom";

const THEME = {
	background: "#050d10",
	foreground: "#d5e7ea",
	cursor: "#8fe3f0",
	cursorAccent: "#050d10",
	selectionBackground: "rgba(143, 227, 240, 0.28)",
	black: "#0b1c21",
	red: "#ff6b5f",
	green: "#6ef0a2",
	yellow: "#ffb547",
	blue: "#6fb3ff",
	magenta: "#d39bff",
	cyan: "#8fe3f0",
	white: "#d5e7ea",
	brightBlack: "#4b6a70",
	brightRed: "#ff8f86",
	brightGreen: "#9af7be",
	brightYellow: "#ffcd80",
	brightBlue: "#9ccbff",
	brightMagenta: "#e3bdff",
	brightCyan: "#c2f2f9",
	brightWhite: "#e6fbff",
};

/** One shared terminal session, drawn with xterm.js and sized to its box. */
export function Terminal(props: { term: Term; active: boolean }) {
	let box!: HTMLDivElement;
	let host!: HTMLDivElement;
	let shown: Xterm | undefined;
	createEffect(
		() => props.active,
		(active) => {
			if (active) requestAnimationFrame(() => shown?.focus());
		},
	);
	onSettled(() => {
		let xterm = new Xterm({
			fontFamily: '"IBM Plex Mono", ui-monospace, monospace',
			fontSize: 13,
			lineHeight: 1.25,
			cursorBlink: true,
			allowProposedApi: false,
			theme: THEME,
			scrollback: 5000,
		});
		let fit = new FitAddon();
		xterm.loadAddon(fit);
		xterm.open(host);
		shown = xterm;
		let sync = () => {
			if (!box.offsetWidth) return;
			fit.fit();
			props.term.resize(xterm.cols, xterm.rows);
		};
		let observer = new ResizeObserver(sync);
		observer.observe(box);
		sync();
		let input = xterm.onData((data) => props.term.write(data));
		let reader = props.term.output.getReader();
		let alive = true;
		void (async () => {
			for (
				let r = await reader.read();
				alive && !r.done;
				r = await reader.read()
			)
				xterm.write(r.value);
		})();
		void props.term.ended.then((end) => {
			if (end.type === "left") return;
			let why =
				end.type === "exit"
					? `exited with ${end.code}`
					: end.type === "signal"
						? `killed by signal ${end.signal}`
						: "lost";
			xterm.write(`\r\n\x1b[2m[session ${why}]\x1b[0m\r\n`);
		});
		if (props.active) xterm.focus();
		return () => {
			alive = false;
			observer.disconnect();
			input.dispose();
			reader.cancel().catch(() => {});
			xterm.dispose();
		};
	});
	return (
		<div ref={box} class="screen">
			<div ref={host} class="screen-host" />
		</div>
	);
}
