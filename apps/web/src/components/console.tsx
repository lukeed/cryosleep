import { Button } from "@ui-sdk/solid/button";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/solid/tabs";
import { createEffect, createSignal, For, onSettled, Show } from "solid-js";

import { Terminal } from "./terminal";

import type { Client, Session, Term } from "@cryosleep/intercom";
import type { JSX } from "@solidjs/web";

/** A machine's shared terminals as tabs, with room for actions in the bar. */
export function Console(props: {
	client: Client;
	actions?: JSX.Element;
	status?: JSX.Element;
	/** Shown under the terminals, such as the activity drawer. */
	below?: JSX.Element;
}) {
	let [sessions, setSessions] = createSignal<Session[]>([]);
	let [terms, setTerms] = createSignal<Term[]>([]);
	let [active, setActive] = createSignal<string | null>(null);
	let bar!: HTMLDivElement;

	createEffect(
		() => active(),
		(id) => {
			if (!id) return;
			requestAnimationFrame(() =>
				bar
					.querySelector('[role="tab"][aria-selected="true"]')
					?.scrollIntoView({ block: "nearest", inline: "nearest" }),
			);
		},
	);
	let [error, setError] = createSignal<string | undefined>();
	/** Someone else typing into the terminal on screen. */
	let typist = () => {
		let who = sessions().find((s) => s.id === active())?.typing;
		return who && who !== props.client.name ? who : undefined;
	};

	let view = async (session?: string) => {
		let existing = terms().find((t) => t.id === session);
		if (existing) return setActive(existing.id);
		try {
			let term = await props.client.open({ cols: 100, rows: 30, session });
			setTerms([...terms(), term]);
			setActive(term.id);
			void term.ended.then(() => {
				setTerms(terms().filter((t) => t !== term));
				if (active() === term.id) setActive(terms()[0]?.id ?? null);
			});
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	};

	onSettled(() => {
		setSessions(props.client.sessions());
		props.client.watch((list) => setSessions(list));
		void view(props.client.sessions()[0]?.id);
	});

	return (
		<Tabs
			class="console"
			value={active()}
			onValueChange={(id) => id && void view(id)}
		>
			<div class="console-bar" ref={bar}>
				<TabsList class="tabs" aria-label="Terminal sessions">
					<For each={sessions()}>
						{(s) => (
							<TabsTab class="tab" value={s.id}>
								<span
									class="led"
									data-state={
										s.typing && s.typing !== props.client.name
											? "typing"
											: "running"
									}
								/>
								{s.title}
								<Show when={s.viewers > 1}>
									<span
										class="viewers"
										title={`On this terminal: ${s.crew.join(", ")}`}
									>
										×{s.viewers}
									</span>
								</Show>
							</TabsTab>
						)}
					</For>
				</TabsList>
				<Button class="tab icon" aria-label="New shell" onClick={() => view()}>
					<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
						<path d="M6 1v10M1 6h10" stroke="currentColor" stroke-width="1.5" />
					</svg>
				</Button>
				<span class="spacer" />
				<div class="bar-actions">
					{props.status}
					{props.actions}
				</div>
			</div>
			<div class="screens">
				<For each={terms()}>
					{(t) => (
						<TabsPanel class="screen-panel" value={t.id} keepMounted>
							<Terminal term={t} active={active() === t.id} />
						</TabsPanel>
					)}
				</For>
				<p class="typing" aria-live="polite">
					<Show when={typist()}>{(who) => `${who()} is typing`}</Show>
				</p>
				<Show when={error()}>
					<p class="error" style={{ padding: "12px" }}>
						{error()}
					</p>
				</Show>
			</div>
			{props.below}
		</Tabs>
	);
}
