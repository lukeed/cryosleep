import * as bridge from "@cryosleep/bridge";
import { Portal } from "@solidjs/web";
import { Button } from "@ui-sdk/solid/button";
import { Input } from "@ui-sdk/solid/input";
import { toast } from "@ui-sdk/solid/toast";
import {
	createSignal,
	flush,
	lazy,
	Loading,
	Match,
	Show,
	Switch,
} from "solid-js";

import { DemoHead } from "../components/demo-head";
import { StageBar } from "../components/stage";
import { Qr } from "../components/qr";
import { Unsupported } from "../components/unsupported";
import * as support from "../lib/support";
import * as analytics from "../lib/analytics";
import { API } from "../lib/config";
import { attempt } from "../lib/credentials";
import * as leave from "../lib/leave";
import * as machine from "../lib/machine";
import * as limits from "../lib/limits";

import type { Hosting, Room } from "@cryosleep/bridge";
import type { Client } from "@cryosleep/intercom";
import type { Stage } from "../components/stage";
import type { JSX } from "@solidjs/web";

const Console = lazy(() => import("../components/console"), {
	export: "Console",
});

function message(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/**
 * One person at the machine: what they see, their way into the room, and the
 * machine while they host it.
 */
function seat(name: string) {
	let [client, setClient] = createSignal<Client | undefined>();
	let [hosting, setHosting] = createSignal<Hosting | undefined>();
	let [room, setRoom] = createSignal<Room | undefined>();
	let [status, setStatus] = createSignal("");
	/** What the seat waits on while it joins, or while a machine comes to it. */
	let [stage, setStage] = createSignal<Stage | undefined>();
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
		stage,
		setStage,
		show,
		setHosting,
		/**
		 * Follows `r`: views whoever hosts, and takes the machine when it is handed
		 * over.
		 */
		board(r: Room) {
			setRoom(r);
			bridge.view(r, {
				name,
				client(c) {
					setStage(undefined);
					show(c);
					setStatus("crew");
				},
			});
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
				async hosting(h) {
					setHosting(h);
					show(
						(
							await machine.attach(h.vm, {
								host: h.host,
								name,
								unkernel: h.unkernel,
								distro: h.distro,
							})
						).client,
					);
					setStage(undefined);
					setStatus("host");
				},
				failed() {
					setStage(undefined);
					setStatus("crew");
				},
			});
		},
	};
}

type Seat = ReturnType<typeof seat>;

const STEPS = [
	"Start the machine in seat 1, and type something in it.",
	"Join as seat 2, or copy its link and open it in another tab or on your phone.",
	"Type in either seat and watch the other. Then hand the machine over: it moves, mid-command.",
];

/**
 * /d/crew: two seats at one machine, in one tab, joined through a real crew
 * room.
 */
export function Crew() {
	let one = seat("seat 1");
	let two = seat("seat 2");
	let [stage, setStage] = createSignal("");
	let [error, setError] = createSignal("");
	let [ready, setReady] = createSignal(false);
	let runs = support.machines();
	let [room, setRoom] = createSignal<Room | undefined>();
	let check!: HTMLDivElement;
	let vm: machine.Booted["vm"] | undefined;
	let local: machine.Local | undefined;

	let start = async () => {
		setError("");
		try {
			setStage("warming the kernel");
			({ vm } = await machine.boot(setStage));
			local = await machine.attach(vm, { name: one.name });
			leave.hold();
			one.show(local.client);
			one.setStatus("host");
			setReady(true);
		} catch (err) {
			setStage("");
			setError(message(err));
		}
	};

	/** The crew room seat 1 hosts, opened on first use. */
	let opened = async (): Promise<Room> => {
		let r = room();
		if (r) return r;
		if (!vm || !local) throw new Error("Start the machine first.");
		two.setStage({ label: "Opening a room", progress: null });
		r = await attempt(
			check,
			(creds) =>
				bridge.create({
					api: API,
					web: location.origin,
					name: one.name,
					runs,
					...creds,
				}),
			() =>
				two.setStage({ label: "Waiting for the human check", progress: null }),
		);
		one.setHosting({
			...bridge.serve(r, vm, local.host),
			distro: local.distro,
			unkernel: local.unkernel,
		});
		one.board(r);
		limits.watch(r);
		setRoom(r);
		analytics.track("invite", { from: "crew" });
		return r;
	};

	let aboard = async () => {
		setError("");
		try {
			let r = await opened();
			two.setStage({ label: "Connecting", progress: null });
			two.board(
				await bridge.join(r.secret, {
					api: API,
					web: location.origin,
					name: two.name,
					runs,
				}),
			);
		} catch (err) {
			two.setStage(undefined);
			setError(message(err));
		}
	};

	let invite = async () => {
		setError("");
		try {
			let r = await opened();
			two.setStage(undefined);
			await navigator.clipboard.writeText(r.link);
			toast("Link copied", {
				description: "Open it in another tab: it joins as crew.",
			});
		} catch (err) {
			two.setStage(undefined);
			setError(message(err));
		}
	};

	let handoff = async (from: Seat, to: Seat) => {
		let r = from.room();
		let h = from.hosting();
		let dest = to.room()?.you;
		if (!r || !h || !dest) return;
		setError("");
		from.setStatus("handing over");
		from.setStage({ label: "Sending", progress: null });
		try {
			await bridge.handoff(r, h, dest, {
				progress: (sent, total) =>
					from.setStage({
						label: "Sending",
						progress: total ? Math.round((sent / total) * 100) : null,
					}),
			});
			from.setHosting(undefined);
		} catch (err) {
			from.setStage(undefined);
			from.setStatus("host");
			setError(`${message(err)} The machine stayed in ${from.name}.`);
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
		<Show
			when={s.hosting() && other(s).room() && s.status() !== "handing over"}
		>
			<Button
				class="button ghost"
				data-agent-confirm={`Moves the machine to ${other(s).name}; it stops running in ${s.name}`}
				onClick={() => void handoff(s, other(s))}
			>
				Transfer
			</Button>
		</Show>
	);

	let screen = (s: Seat, empty: JSX.Element): JSX.Element => (
		<Switch>
			<Match when={s.client()}>
				{(c) => (
					<Loading>
						<Console
							client={c()}
							status={bar(s)}
							actions={actions(s)}
							below={
								<Show when={s.stage()}>
									{(st) => (
										<div class="seat-stage">
											<StageBar stage={st()} />
										</div>
									)}
								</Show>
							}
						/>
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
			<DemoHead
				label="bridge · intercom · demo"
				heading="Two seats, one machine"
				steps={STEPS}
			/>
			<div class="seats">
				<section class="seat panel" aria-label="Seat 1">
					{screen(
						one,
						<>
							<span class="label">seat 1</span>
							<p>The host: the machine runs here.</p>
							<Show
								when={one.status() || stage()}
								fallback={
									<>
										<Show when={!runs}>
											<Unsupported />
										</Show>
										<Button
											class="button primary"
											disabled={!runs}
											onClick={start}
										>
											Start the machine
										</Button>
									</>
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
							<p>Crew: joins through a room, as anyone with the link would.</p>
							<Show
								when={two.stage()}
								fallback={
									<div class="row start">
										<Button
											class="button primary"
											disabled={!ready()}
											onClick={aboard}
										>
											Join as seat 2
										</Button>
										<Button
											class="button ghost"
											disabled={!ready()}
											onClick={invite}
										>
											Copy its link
										</Button>
									</div>
								}
							>
								{(st) => <StageBar stage={st()} />}
							</Show>
							<Show when={!two.stage() && room()}>
								{(r) => (
									<>
										<Qr text={r().link} label="Code to scan with a phone" />
										<Input
											class="input"
											readonly
											aria-label="Invite link"
											value={r().link}
											data-agent-secret
											onFocus={(e) => e.currentTarget.select()}
										/>
									</>
								)}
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
