import * as bridge from "@cryosleep/bridge";
import * as shuttle from "@cryosleep/shuttle";
import { createSignal, For, Match, Show, Switch } from "solid-js";

import { Console } from "../components/console";
import * as auth from "../lib/auth";
import { API, KERNEL } from "../lib/config";
import * as machine from "../lib/machine";

import type { Client } from "@cryosleep/intercom";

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

/** /r#secret: join a crew. View the host's terminals, and take over the machine when it is handed to you. */
export function Room() {
	let secret = bridge.parse(location.href);
	let [name, setName] = createSignal(
		auth.user()?.login ?? NAMES[Math.floor(Math.random() * NAMES.length)]!,
	);
	let [room, setRoom] = createSignal<bridge.Room | undefined>();
	let [client, setClient] = createSignal<Client | undefined>();
	let [hosting, setHosting] = createSignal<bridge.Hosting | undefined>();
	let [peers, setPeers] = createSignal<bridge.PeerInfo[]>([]);
	let [status, setStatus] = createSignal("");
	let [error, setError] = createSignal(
		secret
			? ""
			: "This link is missing its key. Ask for the whole link, including the part after #.",
	);

	let join = async () => {
		if (!secret) return;
		setStatus("docking");
		try {
			let r = await bridge.join(secret, {
				api: API,
				web: location.origin,
				name: name(),
			});
			setRoom(r);
			setPeers(r.peers());
			r.watch(() => setPeers(r.peers()));
			bridge.follow(r, {
				resume: (p) => shuttle.resume(p, { kernel: KERNEL }),
				progress: (got, total) =>
					setStatus(
						`receiving the machine ${total ? Math.round((got / total) * 100) : 0}%`,
					),
				async hosting(h) {
					setHosting(h);
					setStatus("you are the host");
					setClient((await machine.attach(h.vm, h.host)).client);
				},
			});
			bridge.view(r, {
				name: name(),
				client(c) {
					setClient(c);
					setStatus("aboard");
				},
			});
			if (!r.host()) setStatus("waiting for the host");
		} catch (err) {
			setStatus("");
			setError(err instanceof Error ? err.message : String(err));
		}
	};

	let handoff = async (to: string) => {
		let r = room();
		let h = hosting();
		if (!r || !h) return;
		setStatus("handing over");
		setClient(undefined);
		setHosting(undefined);
		await bridge.handoff(r, h, to);
	};

	return (
		<Switch>
			<Match when={client()}>
				{(c) => (
					<main class="shell machine-page">
						<div class="panel">
							<Console
								client={c()}
								status={
									<span class="status">
										<span class="led" data-state="running" />
										<strong>{status()}</strong> · {peers().length + 1} aboard
									</span>
								}
								actions={
									<Show when={hosting() && peers().length}>
										<For each={peers()}>
											{(p) => (
												<button
													class="button ghost"
													onClick={() => void handoff(p.id)}
												>
													Hand to {p.name}
												</button>
											)}
										</For>
									</Show>
								}
							/>
						</div>
					</main>
				)}
			</Match>
			<Match when={true}>
				<main class="shell center">
					<section class="card panel">
						<span class="label">bridge · crew invite</span>
						<h2>You are invited aboard</h2>
						<p>
							The machine runs in the host's browser. You share its terminals,
							peer to peer. The host can hand the machine to you.
						</p>
						<label class="field">
							<span class="label">your name</span>
							<input
								value={name()}
								maxlength={40}
								onInput={(e) => setName(e.currentTarget.value)}
							/>
						</label>
						<Show when={status()}>
							<p class="status">
								<span class="led" data-state="thawing" />
								<strong>{status()}</strong>
							</p>
						</Show>
						<Show when={error()}>
							<p class="error">{error()}</p>
						</Show>
						<button
							class="button primary"
							disabled={!secret || !!room()}
							onClick={join}
						>
							Board
						</button>
					</section>
				</main>
			</Match>
		</Switch>
	);
}
