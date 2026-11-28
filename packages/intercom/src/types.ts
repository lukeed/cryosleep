import type { PtyEnd } from "unkernel";

/** A shared terminal, as viewers see it. */
export type Session = {
	id: string;
	title: string;
	cols: number;
	rows: number;
	viewers: number;
};

export type Ended = PtyEnd | { type: "left" };
