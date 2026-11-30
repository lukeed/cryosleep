import { createAgent, registerTools } from "@ui-sdk/solid/agent";
import { confirm } from "@ui-sdk/solid/alert-dialog";
import { createSignal } from "solid-js";

let [asking, setAsking] = createSignal(false);

/**
 * True while a person is asked to allow an assistant's step; popovers stay open
 * so the step can still press inside them.
 */
export { asking };

/**
 * The bridge an assistant uses to read and operate this page: through WebMCP in
 * the browser, or `agent` in tests.
 */
export const agent = createAgent({
	async allow(step) {
		if (!step.confirm) return true;
		setAsking(true);
		try {
			return await confirm({
				title: "Let the assistant do this?",
				description: step.confirm,
				confirmLabel: "Allow",
			});
		} finally {
			setAsking(false);
		}
	},
});

registerTools(agent, { allow: () => true });

if (import.meta.env.DEV) Object.assign(globalThis, { cryosleepAgent: agent });
