import { createSignal, For, onSettled, Show } from "solid-js";

import { Terminal } from "./terminal";

import type { Client, Session, Term } from "@cryosleep/intercom";
import type { JSX } from "@solidjs/web";

/** A machine's shared terminals as tabs, with room for actions in the bar. */
export function Console(props: {
	client: Client;
	actions?: JSX.Element;
	status?: JSX.Element;
}) {
	let [sessions, setSessions] = createSignal<Session[]>(
		props.client.sessions(),
	);
	let [terms, setTerms] = createSignal<Term[]>([]);
	let [active, setActive] = createSignal<string | undefined>();
	let [error, setError] = createSignal<string | undefined>();

	let size = { cols: 100, rows: 30 };

	let view = async (session?: string) => {
		let existing = terms().find((t) => t.id === session);
		if (existing) return setActive(existing.id);
		try {
			let term = await props.client.open({ ...size, session });
			setTerms([...terms(), term]);
			setActive(term.id);
			void term.ended.then(() => {
				setTerms(terms().filter((t) => t !== term));
				if (active() === term.id) setActive(terms()[0]?.id);
			});
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	};

	onSettled(() => {
		props.client.watch((list) => setSessions(list));
		let first = props.client.sessions()[0];
		void view(first?.id);
	});

	return (
		<div class="console">
			<div class="console-bar">
				<div class="tabs" role="tablist">
					<For each={sessions()}>
						{(s) => (
							<button
								class="tab"
								role="tab"
								aria-selected={active() === s.id ? "true" : "false"}
								onClick={() => void view(s.id)}
							>
								<span class="led" data-state="running" />
								{s.title}
								<Show when={s.viewers > 1}>
									<span class="viewers">×{s.viewers}</span>
								</Show>
							</button>
						)}
					</For>
					<button
						class="tab"
						title="New shell"
						aria-label="New shell"
						onClick={() => void view()}
					>
						+
					</button>
				</div>
				<span class="spacer" />
				<div class="bar-actions">
					{props.status}
					{props.actions}
				</div>
			</div>
			<div style={{ position: "relative", "min-height": "0" }}>
				<For each={terms()}>
					{(t) => <Terminal term={t} active={active() === t.id} />}
				</For>
				<Show when={error()}>
					<p class="error" style={{ padding: "12px" }}>
						{error()}
					</p>
				</Show>
			</div>
		</div>
	);
}
