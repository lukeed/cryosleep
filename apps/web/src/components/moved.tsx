import { Button } from "@ui-sdk/solid/button";
import { toast } from "@ui-sdk/solid/toast";
import { createSignal } from "solid-js";

import { CopyLink } from "./actions";
import { Qr } from "./qr";

function message(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/**
 * Where a moved machine went: its link, a code to scan, and a way to run a copy
 * here too.
 */
export function Moved(props: { link: string; onResume: () => Promise<void> }) {
	let [busy, setBusy] = createSignal(false);
	let resume = async () => {
		setBusy(true);
		try {
			await props.onResume();
		} catch (err) {
			setBusy(false);
			toast("The copy did not start", { description: message(err) });
		}
	};
	return (
		<section class="go panel" aria-label="The machine moved">
			<div class="go-main">
				<span class="label">moved</span>
				<h2>It left this tab, mid&#8209;command</h2>
				<p>It carries on wherever you open this link, from where it stopped.</p>
				<CopyLink link={props.link} name="Moved machine link" bare />
				<a class="button primary" href={props.link}>
					Open link
				</a>
			</div>
			<div class="go-code">
				<Qr text={props.link} label="Code to scan with a phone" />
				<span class="label">or scan it with your phone</span>
			</div>
			<div class="go-keep">
				<p>
					Want it here too? This starts a second copy in this tab; the link
					still opens.
				</p>
				<Button class="button ghost" disabled={busy()} onClick={resume}>
					{busy() ? "Starting" : "Run a copy here"}
				</Button>
			</div>
		</section>
	);
}
