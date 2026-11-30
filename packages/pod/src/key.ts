const KEY = /^AGE-SECRET-KEY-1[0-9A-Z]{58}$/;

/**
 * Whether `text` has the shape of a pod key. Its own entry, so link parsing
 * loads no kernel code.
 *
 * @example
 * 	isKey(location.hash.slice(1));
 */
export function isKey(text: string): boolean {
	return KEY.test(text);
}
