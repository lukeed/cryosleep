/** The browsers that run machines: unkernel needs WebAssembly JSPI. */
export const BROWSERS =
	"Chrome or Edge 137+, Firefox 153+, or Safari 27+ (iOS 27 on an iPhone or iPad)";

/**
 * Whether this browser can run a machine: WebAssembly, BigInt, and JSPI
 * (`WebAssembly.Suspending` and `WebAssembly.promising`). It loads nothing, so
 * a page can ask before anyone presses Thaw.
 *
 * @example
 * 	if (!support.machines()) explain();
 */
export function machines(): boolean {
	return (
		typeof WebAssembly === "object" &&
		typeof BigInt === "function" &&
		typeof Reflect.get(WebAssembly, "Suspending") === "function" &&
		typeof Reflect.get(WebAssembly, "promising") === "function"
	);
}
