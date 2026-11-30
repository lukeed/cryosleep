import { Button } from "@ui-sdk/solid/button";
import { toast } from "@ui-sdk/solid/toast";

import { Qr } from "./qr";

/** Where a moved machine landed: a code to scan with a phone, and its link. */
export function Moved(props: { link: string }) {
	let copy = async () => {
		await navigator.clipboard.writeText(props.link);
		toast("Link copied");
	};
	return (
		<section class="moved panel" aria-label="The machine moved">
			<Qr text={props.link} label="The moved machine's link" />
			<div class="moved-text">
				<span class="label">in transit</span>
				<h2>It stopped here, mid-command</h2>
				<p>
					Scan the code with your phone, or open the link on another computer.
					It carries on there from where it stopped.
				</p>
				<div class="row start">
					<a class="button primary" href={props.link}>
						Open where it landed
					</a>
					<Button class="button ghost" onClick={copy}>
						Copy link
					</Button>
				</div>
			</div>
		</section>
	);
}
