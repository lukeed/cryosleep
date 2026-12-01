import { isKey } from "@cryosleep/pod/key";
import { Button } from "@ui-sdk/solid/button";
import { Field, FieldLabel } from "@ui-sdk/solid/field";
import { Input } from "@ui-sdk/solid/input";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/solid/menu";
import {
	createSignal,
	flush,
	For,
	lazy,
	Loading,
	Match,
	Show,
	Switch,
} from "solid-js";

import { StageBar } from "../components/stage";
import * as analytics from "../lib/analytics";
import * as auth from "../lib/auth";
import * as leave from "../lib/leave";
import * as limits from "../lib/limits";
import * as support from "../lib/support";
import { API } from "../lib/config";

import type { Hosting, PeerInfo, Room as Crew } from "@cryosleep/bridge";
import type { Client } from "@cryosleep/intercom";
import type { Stage } from "../components/stage";

const Console = lazy(() => import("../components/console"), {
	export: "Console",
});

const NAMES = [
	"ripley",
	"dallas",
	"kane",
	"lambert",
	"parker",
	"brett",
	"ash",
	"hicks",
	"bishop",
	"vasquez",
];

function secretOf(): string | undefined {
	let hash = decodeURIComponent(location.hash.slice(1));
	return location.pathname === "/r" && isKey(hash) ? hash : undefined;
}

/**
 * /r#secret: join a crew. View the host's terminals, and take over the machine
 * when it is handed to you.
 */
export function Room() {
	let secret = secretOf();
	let [name, setName] = createSignal(
		auth.user()?.login ?? NAMES[Math.floor(Math.random() * NAMES.length)]!,
	);
	let [room, setRoom] = createSignal<Crew | undefined>();
	let [client, setClient] = createSignal<Client | undefined>();
	let [hosting, setHosting] = createSignal<Hosting | undefined>();
	let [peers, setPeers] = createSignal<PeerInfo[]>([]);
	let [status, setStatus] = createSignal("");
	let [stage, setStage] = createSignal<Stage | undefined>();
	let [error, setError] = createSignal(
		secret
			? ""
			: "This link is missing its key. Ask for the whole link, including the part after #.",
	);

	let release = () => {};

	let join = async () => {
		if (!secret) return;
		setStage({ label: "Connecting", progress: null });
		try {
			let [bridge, machine] = await Promise.all([
				import("@cryosleep/bridge"),
				import("../lib/machine"),
			]);
			let r = await bridge.join(secret, {
				api: API,
				web: location.origin,
				name: name(),
				runs: support.machines(),
			});
			setRoom(r);
			limits.watch(r);
			analytics.track("join");
			setPeers(r.peers());
			r.watch(() => setPeers(r.peers()));
			bridge.follow(r, {
				resume(p) {
					setStage({ label: "Restoring", progress: null });
					return machine.resume(p);
				},
				progress: (got, total) =>
					setStage({
						label: "Downloading",
						progress: total ? Math.round((got / total) * 100) : null,
					}),
				failed: () => setStage(undefined),
				async hosting(h) {
					release();
					release = leave.hold();
					setHosting(h);
					setStage(undefined);
					setStatus("you are the host");
					let local = await machine.attach(h.vm, {
						host: h.host,
						name: name(),
						unkernel: h.unkernel,
						distro: h.distro,
					});
					setClient(undefined);
					flush();
					setClient(local.client);
				},
			});
			bridge.view(r, {
				name: name(),
				client(c) {
					setClient(undefined);
					flush();
					setClient(c);
					setStage(undefined);
					setStatus("watching");
				},
			});
			if (!r.host())
				setStage({ label: "Waiting for the host", progress: null });
		} catch (err) {
			setStage(undefined);
			setError(err instanceof Error ? err.message : String(err));
		}
	};

	let handoff = async (to: string) => {
		let r = room();
		let h = hosting();
		if (!r || !h) return;
		let bridge = await import("@cryosleep/bridge");
		setError("");
		setStatus("handing over");
		try {
			await bridge.handoff(r, h, to);
			release();
			setHosting(undefined);
			setClient(undefined);
		} catch (err) {
			setStatus("you are the host");
			setError(
				`${err instanceof Error ? err.message : String(err)} The machine stayed here.`,
			);
		}
	};

	return (
		<Switch>
			<Match when={client()}>
				{(c) => (
					<main class="shell machine-page">
						<div class="panel">
							<Loading>
								<Console
									client={c()}
									status={
										<span class="status">
											<span class="led" data-state="running" />
											<strong>{status()}</strong> · {peers().length + 1} in the
											room
										</span>
									}
									below={
										<Show when={stage()}>
											{(st) => (
												<div class="seat-stage">
													<StageBar stage={st()} />
												</div>
											)}
										</Show>
									}
									actions={
										<Show
											when={
												hosting() &&
												status() !== "handing over" &&
												peers().some((p) => p.runs)
											}
										>
											<Menu onAction={(id) => void handoff(String(id))}>
												<MenuTrigger class="button ghost">Transfer</MenuTrigger>
												<MenuContent class="menu panel">
													<For each={peers().filter((p) => p.runs)}>
														{(p) => (
															<MenuItem
																class="menu-item"
																value={p.id}
																data-agent-confirm={`Gives this machine to ${p.name}; it stops running here`}
															>
																{p.name}
															</MenuItem>
														)}
													</For>
												</MenuContent>
											</Menu>
										</Show>
									}
								/>
							</Loading>
						</div>
						<Show when={error()}>
							<p class="error">{error()}</p>
						</Show>
					</main>
				)}
			</Match>
			<Match when={true}>
				<main class="shell center">
					<section class="card panel">
						<span class="label">bridge · invite</span>
						<h2>You are invited to a machine</h2>
						<p>
							The machine runs in the host's browser. You share its terminals,
							peer to peer. The host can hand the machine to you.
						</p>
						<Show when={!support.machines()}>
							<p class="unsupported" role="note">
								<strong>
									You can watch and type, but not take the machine.
								</strong>{" "}
								This browser can't run one: it needs {support.BROWSERS}.
							</p>
						</Show>
						<Field class="field">
							<FieldLabel class="label">Your name</FieldLabel>
							<Input
								class="input"
								value={name()}
								maxlength={40}
								onValueChange={(v) => setName(String(v))}
							/>
						</Field>
						<Show when={stage()}>{(st) => <StageBar stage={st()} />}</Show>
						<Show when={error()}>
							<p class="error">{error()}</p>
						</Show>
						<Button
							class="button primary"
							disabled={!secret || !!room()}
							onClick={join}
						>
							Join
						</Button>
					</section>
				</main>
			</Match>
		</Switch>
	);
}
