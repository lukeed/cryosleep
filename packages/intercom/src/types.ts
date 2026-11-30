import type { PtyEnd } from "unkernel";

/** A shared terminal, as viewers see it. */
export type Session = {
	id: string;
	title: string;
	cols: number;
	rows: number;
	viewers: number;
	/** The names of everyone viewing it. */
	crew: string[];
	/** Who typed into it last, until they pause. */
	typing?: string;
};

export type Ended = PtyEnd | { type: "left" };
