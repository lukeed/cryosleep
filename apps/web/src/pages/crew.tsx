import * as bridge from "@cryosleep/bridge";
import { Portal } from "@solidjs/web";
import { Button } from "@ui-sdk/solid/button";
import {
	createSignal,
	flush,
	lazy,
	Loading,
	Match,
	Show,
	Switch,
} from "solid-js";

import * as analytics from "../lib/analytics";
import { API } from "../lib/config";
import { credentials } from "../lib/credentials";
import * as leave from "../lib/leave";
import * as machine from "../lib/machine";

import type { Hosting, Room } from "@cryosleep/bridge";
import type { Client } from "@cryosleep/intercom";
import type { JSX } from "@solidjs/web";

const Console = lazy(() => import("../components/console"), {
	export: "Console",
});

function message(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** One person at the machine: what they see, their way into the room, and the machine while they host it. */
function seat(name: string) {
	let [client, setClient] = createSignal<Client | undefined>();
	let [hosting, setHosting] = createSignal<Hosting | undefined>();
	let [room, setRoom] = createSignal<Room | undefined>();
	let [status, setStatus] = createSignal("");
	/** Shows `c` in place of whatever the seat showed. */
	let show = (c: Client | undefined) => {
		setClient(undefined);
		flush();
		setClient(c);
	};
	return {
		name,
		client,
		hosting,
		room,
		status,
		setStatus,
		show,
		setHosting,
		/** Follows `r`: views whoever hosts, and takes the machine when it is handed over. */
		board(r: Room) {
			setRoom(r);
			bridge.view(r, {
				name,
				client(c) {
					show(c);
					setStatus("crew");
				},
			});
			bridge.follow(r, {
				resume: (p) => machine.resume(p),
				progress: (got, total) =>
					setStatus(
						`receiving ${total ? Math.round((got / total) * 100) : 0}%`,
					),
				async hosting(h) {
					setHosting(h);
					show((await machine.attach(h.vm, h.host)).client);
					setStatus("host");
				},
			});
		},
	};
}

type Seat = ReturnType<typeof seat>;

/** /crew: two seats at one machine, in one tab, joined through a real crew room. */
export function Crew() {
	let one = seat("seat 1");
	let two = seat("seat 2");
	let [stage, setStage] = createSignal("");
	let [error, setError] = createSignal("");
	let [ready, setReady] = createSignal(false);
	let check!: HTMLDivElement;
	let vm: machine.Booted["vm"] | undefined;
	let local: machine.Local | undefined;

	let start = async () => {
		setError("");
		try {
			setStage("warming the kernel");
			({ vm } = await machine.boot(setStage));
			local = await machine.attach(vm);
			leave.hold();
			one.show(local.client);
			one.setStatus("host");
			setReady(true);
		} catch (err) {
			setStage("");
			setError(message(err));
		}
	};

	let aboard = async () => {
		if (!vm || !local) return;
		setError("");
		try {
			two.setStatus("checking");
			let creds = await credentials(check);
			two.setStatus("opening a crew room");
			let room = await bridge.create({
				api: API,
				web: location.origin,
				name: one.name,
				...creds,
			});
			one.setHosting({
				...bridge.serve(room, vm, local.host),
				distro: machine.distro(),
			});
			one.board(room);
			two.setStatus("boarding");
			two.board(
				await bridge.join(room.secret, {
					api: API,
					web: location.origin,
					name: two.name,
				}),
			);
			analytics.track("invite", { from: "crew" });
		} catch (err) {
			two.setStatus("");
			setError(message(err));
		}
	};

	let handoff = async (from: Seat, to: Seat) => {
		let r = from.room();
		let h = from.hosting();
		let dest = to.room()?.you;
		if (!r || !h || !dest) return;
		from.setHosting(undefined);
		from.show(undefined);
		from.setStatus("handing over");
		try {
			await bridge.handoff(r, h, dest);
		} catch (err) {
			setError(message(err));
		}
	};

	let other = (s: Seat) => (s === one ? two : one);

	let bar = (s: Seat): JSX.Element => (
		<>
			<span class="status">
				<span
					class="led"
					data-state={
						s.status() === "host" || s.status() === "crew"
							? "running"
							: "thawing"
					}
				/>
				<strong>{s.name}</strong> · {s.status()}
			</span>
		</>
	);

	let actions = (s: Seat): JSX.Element => (
		<Show when={s.hosting() && other(s).room()}>
			<Button
				class="button ghost"
				data-agent-confirm={`Moves the machine to ${other(s).name}; it stops running in ${s.name}`}
				onClick={() => void handoff(s, other(s))}
			>
				Hand over
			</Button>
		</Show>
	);

	let screen = (s: Seat, empty: JSX.Element): JSX.Element => (
		<Switch>
			<Match when={s.client()}>
				{(c) => (
					<Loading>
						<Console client={c()} status={bar(s)} actions={actions(s)} />
					</Loading>
				)}
			</Match>
			<Match when={true}>
				<div class="seat-empty">{empty}</div>
			</Match>
		</Switch>
	);

	return (
		<main class="shell crew-page">
			<header class="crew-head">
				<span class="label">bridge · intercom · demo</span>
				<h2>Two seats, one machine</h2>
				<p>
					Both seats are in this tab, but they meet the way two people do:
					through a crew room, peer to peer. Type in one and watch the other;
					the terminal fits the smaller seat. Hand the machine over, and it
					moves mid-command.
				</p>
			</header>
			<div class="seats">
				<section class="seat panel" aria-label="Seat 1">
					{screen(
						one,
						<>
							<span class="label">seat 1</span>
							<p>
								Start a machine here, and type something in it. The second seat
								catches up on what it missed.
							</p>
							<Show
								when={one.status() || stage()}
								fallback={
									<Button class="button primary" onClick={start}>
										Start the machine
									</Button>
								}
							>
								<p class="status">
									<span class="led" data-state="thawing" />
									<strong>{one.status() || stage()}</strong>
								</p>
							</Show>
						</>,
					)}
				</section>
				<section class="seat seat-narrow panel" aria-label="Seat 2">
					{screen(
						two,
						<>
							<span class="label">seat 2</span>
							<p>
								Then bring this seat aboard. It joins through a crew room, as
								anyone with an invite link would.
							</p>
							<Show
								when={two.status()}
								fallback={
									<Button
										class="button primary"
										disabled={!ready()}
										onClick={aboard}
									>
										Bring seat 2 aboard
									</Button>
								}
							>
								<p class="status">
									<span class="led" data-state="thawing" />
									<strong>{two.status()}</strong>
								</p>
							</Show>
						</>,
					)}
				</section>
			</div>
			<Show when={error()}>
				<p class="error">{error()}</p>
			</Show>
			<Portal>
				<div class="check-float" ref={check} />
			</Portal>
		</main>
	);
}
