import { BROWSERS } from "../lib/support";

/** Why this browser can't run a machine, and which ones can. */
export function Unsupported() {
	return (
		<p class="unsupported" role="note">
			<strong>This browser can't run a machine.</strong> Machines need
			WebAssembly JSPI: {BROWSERS}.
		</p>
	);
}
