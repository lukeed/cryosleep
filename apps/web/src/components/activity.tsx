import { Switch, SwitchThumb } from "@ui-sdk/solid/switch";
import { createSignal, For, onSettled, Show } from "solid-js";

import * as analytics from "../lib/analytics";
import * as programs from "../lib/programs";

import type { Activity, Entry } from "../lib/activity";
import type { Exec, Program } from "../lib/programs";

/** How often the drawer reads the guest's programs again, in ms. */
const POLL = 5000;

function size(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1048576) return `${Math.round(bytes / 1024)} KB`;
	return `${(bytes / 1048576).toFixed(1)} MB`;
}

function detail(e: Entry): string {
	if (e.kind === "lookup")
		return `DNS lookup · ${e.times} ${e.times === 1 ? "time" : "times"}`;
	let tries = `${e.times} ${e.times === 1 ? "connection" : "connections"}`;
	return e.bytes ? `${tries} · ${size(e.bytes)}` : tries;
}

/** Re-reads `activity` whenever it changes. */
function follow(activity: Activity | undefined) {
	let [rows, setRows] = createSignal<Entry[]>(activity?.entries() ?? []);
	let [on, setOn] = createSignal(activity?.allowed() ?? false);
	onSettled(() =>
		activity?.watch(() => {
			setRows(activity.entries());
			setOn(activity.allowed());
		}),
	);
	return { rows, on };
}

/** The network's state in the console bar; it opens and closes the drawer. */
export function NetStatus(props: {
	activity: Activity | undefined;
	open: boolean;
	onToggle: () => void;
}) {
	let { rows, on } = follow(props.activity);
	let blocked = () => rows().filter((r) => r.state === "blocked").length;
	let hosts = () =>
		rows().filter((r) => r.kind === "connect" && r.state === "allowed").length;
	let text = () => {
		if (!props.activity) return { lead: "", rest: "no network" };
		if (on())
			return hosts()
				? {
						lead: "network on · ",
						rest: `${hosts()} ${hosts() === 1 ? "host" : "hosts"}`,
					}
				: { lead: "", rest: "network on" };
		return blocked()
			? { lead: "network off · ", rest: `${blocked()} blocked` }
			: { lead: "", rest: "network off" };
	};
	return (
		<button
			class="status net-status"
			type="button"
			aria-expanded={props.open ? "true" : "false"}
			title={`${text().lead}${text().rest}: ${
				props.open
					? "hide what this machine does"
					: "show what this machine does"
			}`}
			onClick={() => props.onToggle()}
		>
			<span
				class="led"
				data-state={
					!props.activity
						? undefined
						: on()
							? "running"
							: blocked()
								? "blocked"
								: undefined
				}
			/>
			<span class="wide">{text().lead}</span>
			<span class="rest">{text().rest}</span>
			<svg
				class="chevron"
				width="10"
				height="10"
				viewBox="0 0 10 10"
				aria-hidden="true"
			>
				<path
					d="M2 6.5 5 3.5l3 3"
					fill="none"
					stroke="currentColor"
					stroke-width="1.5"
				/>
			</svg>
		</button>
	);
}

/**
 * Under the terminal: the network switch, what the machine tried to reach, and
 * what runs in it. Its height never changes.
 */
export function Drawer(props: {
	activity: Activity | undefined;
	vm: Exec;
	signedIn: boolean;
	/** Whether this is your own machine, or one thawed from a link. */
	origin: "own" | "link";
	/** Closes the drawer, as Escape does while focus is in it. */
	onClose: () => void;
}) {
	let { rows, on } = follow(props.activity);
	let [running, setRunning] = createSignal<Program[] | undefined>();

	onSettled(() => {
		let live = true;
		let read = () =>
			programs.list(props.vm).then(
				(list) => live && setRunning(list),
				() => {},
			);
		void read();
		let timer = setInterval(read, POLL);
		return () => {
			live = false;
			clearInterval(timer);
		};
	});

	let note = () => {
		if (!props.activity)
			return props.origin === "link"
				? "It was frozen without a network, so it stays offline."
				: "It started without a network. Sign in before you start one to get it.";
		if (!props.signedIn)
			return "Sign in before you restore it to give it a network.";
		return on()
			? "Counts against your 1 GB a day. Turn it off at any time."
			: "Turn network on to let it reach these. It counts against your 1 GB a day.";
	};

	return (
		<section
			class="drawer"
			aria-label="What this machine does"
			onKeyDown={(e) => e.key === "Escape" && props.onClose()}
		>
			<div class="drawer-col">
				<div class="drawer-lead">
					<h3>Network</h3>
					<Show when={props.activity}>
						{(a) => (
							<Switch
								class="switch"
								aria-label="Network"
								checked={on()}
								disabled={!props.signedIn}
								onCheckedChange={(checked) => {
									a().setAllowed(checked);
									analytics.track(checked ? "network:on" : "network:off");
								}}
								data-agent-confirm="Lets this machine reach the internet; it counts against your daily quota"
							>
								<SwitchThumb class="switch-thumb" />
							</Switch>
						)}
					</Show>
				</div>
				<p class="hint">{note()}</p>
			</div>
			<div class="drawer-col">
				<h4 class="label">Reaching for</h4>
				<Show when={rows().length} fallback={<p class="hint">Nothing yet.</p>}>
					<ul class="drawer-list">
						<For each={rows()}>
							{(r) => (
								<li>
									<span class="what">{r.what}</span>
									<span class="state" data-state={r.state}>
										<span
											class="led"
											data-state={
												r.state === "allowed"
													? "running"
													: r.state === "failed"
														? "error"
														: "blocked"
											}
										/>
										{r.state}
									</span>
									<span class="sub">{detail(r)}</span>
								</li>
							)}
						</For>
					</ul>
				</Show>
			</div>
			<div class="drawer-col">
				<h4 class="label">Running</h4>
				<Show when={running()} fallback={<p class="hint">Reading…</p>}>
					{(list) => (
						<Show
							when={list().length}
							fallback={<p class="hint">Nothing besides your shells.</p>}
						>
							<ul class="drawer-list">
								<For each={list()}>
									{(p) => (
										<li>
											<span class="what">{p.command}</span>
											<span class="state">
												{p.ports.length
													? `listens ${p.ports.join(", ")}`
													: p.count > 1
														? `×${p.count}`
														: ""}
											</span>
										</li>
									)}
								</For>
							</ul>
						</Show>
					)}
				</Show>
			</div>
		</section>
	);
}
