import { createSignal, Show } from "solid-js";

import type { JSX } from "@solidjs/web";

/** A docked panel that shows a link to copy, or work in progress. */
export function Sheet(props: {
	label: string;
	title: string;
	body: string;
	link?: string;
	children?: JSX.Element;
	onClose: () => void;
}) {
	let [copied, setCopied] = createSignal(false);
	let copy = async () => {
		if (!props.link) return;
		await navigator.clipboard.writeText(props.link);
		setCopied(true);
		setTimeout(() => setCopied(false), 1600);
	};
	return (
		<aside class="sheet panel" role="dialog" aria-label={props.title}>
			<span class="label">{props.label}</span>
			<h4>{props.title}</h4>
			<p>{props.body}</p>
			<Show when={props.link}>
				<div class="link-field">
					<input
						readonly
						value={props.link}
						onFocus={(e) => e.currentTarget.select()}
						aria-label="Link"
					/>
					<button class="button primary" onClick={copy}>
						{copied() ? "Copied" : "Copy"}
					</button>
				</div>
			</Show>
			{props.children}
			<div class="row">
				<button class="button ghost" onClick={() => props.onClose()}>
					Close
				</button>
			</div>
		</aside>
	);
}
