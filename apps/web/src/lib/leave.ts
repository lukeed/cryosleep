let holds = 0;

function warn(event: BeforeUnloadEvent): void {
	event.preventDefault();
}

/**
 * Makes the browser ask before the page closes or reloads, while a machine runs
 * in it. Returns the release; the warning stays while any hold remains.
 *
 * @example
 * 	let release = leave.hold(); ... release();
 */
export function hold(): () => void {
	if (holds++ === 0) addEventListener("beforeunload", warn);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		if (--holds === 0) removeEventListener("beforeunload", warn);
	};
}
