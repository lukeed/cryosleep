import { For } from "solid-js";

/** What a demo shows and what to try, above its machine. */
export function DemoHead(props: {
	label: string;
	heading: string;
	steps: string[];
}) {
	return (
		<header class="demo-head">
			<div>
				<span class="label">{props.label}</span>
				<h2>{props.heading}</h2>
			</div>
			<ol class="steps">
				<For each={props.steps}>{(step) => <li>{step}</li>}</For>
			</ol>
		</header>
	);
}
