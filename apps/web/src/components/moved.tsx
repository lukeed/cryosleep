import { Button } from "@ui-sdk/solid/button";
import { toast } from "@ui-sdk/solid/toast";
import { createSignal } from "solid-js";

import { CopyLink } from "./actions";
import { Qr } from "./qr";

function message(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/**
 * Where a moved machine landed: a code to scan with a phone, its link, and a
 * way to resume it here too.
 */
export function Moved(props: { link: string; onResume: () => Promise<void> }) {
	let [busy, setBusy] = createSignal(false);
	let resume = async () => {
		setBusy(true);
		try {
			await props.onResume();
		} catch (err) {
			setBusy(false);
			toast("The machine did not resume", { description: message(err) });
		}
	};
	return (
		<section class="moved panel" aria-label="The machine moved">
			<Qr text={props.link} label="Code to scan with a phone" />
			<div class="moved-text">
				<span class="label">in transit</span>
				<h2>It stopped here, mid-command</h2>
				<p>
					Scan the code with your phone, or open the link on another computer.
					It carries on there from where it stopped.
				</p>
				<CopyLink link={props.link} name="Moved machine link" bare />
				<div class="row start">
					<a class="button primary" href={props.link}>
						Open where it landed
					</a>
					<Button class="button ghost" disabled={busy()} onClick={resume}>
						{busy() ? "Resuming" : "Resume machine"}
					</Button>
				</div>
				<p class="hint">
					Resume starts a second copy here: the link still opens.
				</p>
			</div>
		</section>
	);
}
