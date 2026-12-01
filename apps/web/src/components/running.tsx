import * as bridge from "@cryosleep/bridge";
import { Button } from "@ui-sdk/solid/button";
import {
	Popover,
	PopoverContent,
	PopoverDescription,
	PopoverTitle,
	PopoverTrigger,
} from "@ui-sdk/solid/popover";
import { toast } from "@ui-sdk/solid/toast";
import { createSignal, flush, Match, Show, Switch } from "solid-js";

import { Actions, CopyLink } from "./actions";
import { Drawer, NetStatus } from "./activity";
import { Console } from "./console";
import * as auth from "../lib/auth";
import * as machine from "../lib/machine";

import type { Kept } from "@cryosleep/blackbox";
import type { Client } from "@cryosleep/intercom";
import type { KernelInstance } from "unkernel";

/**
 * After a hand-off: the room this tab is crew in, the pod the machine left as,
 * and the new host's terminals.
 */
type Crew = {
	room: bridge.Room;
	data: Blob;
	to: string;
	client?: Client;
};

function message(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** The invite link of the room this tab handed its machine to. */
function RoomLink(props: { crew: Crew }) {
	return (
		<Popover>
			<PopoverTrigger class="button ghost">Invite</PopoverTrigger>
			<PopoverContent class="sheet panel" align="end" collisionPadding={16}>
				<PopoverTitle class="sheet-title">Invite people</PopoverTitle>
				<PopoverDescription class="sheet-body">
					Anyone with the link can use {props.crew.to}'s terminals while{" "}
					{props.crew.to} has the machine.
				</PopoverDescription>
				<CopyLink link={props.crew.room.link} name="Invite link" />
			</PopoverContent>
		</Popover>
	);
}

/**
 * Under the terminal after a transfer: who has the machine, and a way to run
 * this tab's own copy.
 */
function Handed(props: { crew: Crew; onResume: () => Promise<void> }) {
	let [busy, setBusy] = createSignal(false);
	let resume = async () => {
		setBusy(true);
		try {
			await props.onResume();
		} catch (err) {
			setBusy(false);
			toast("The copy did not start", { description: message(err) });
		}
	};
	return (
		<div class="handed" role="status">
			<span class="led" data-state="thawing" />
			<p>
				<strong>{props.crew.to} has the machine.</strong> You see its terminals.
				Your copy, as it was when you transferred it, can still run here.
			</p>
			<Button class="button primary" disabled={busy()} onClick={resume}>
				{busy() ? "Starting" : "Run a copy here"}
			</Button>
		</div>
	);
}

/**
 * A machine running in this tab, with its network, actions, and what happens
 * after it is handed to the crew.
 */
export function Running(props: {
	live: machine.Live;
	/** Whether this is your own machine, or one thawed from a link. */
	origin: "own" | "link";
	/** Opens with the activity drawer showing. */
	drawer?: boolean;
	onMoved: (kept: Kept) => void;
}) {
	let [live, setLive] = createSignal<machine.Live | undefined>(props.live);
	let [hosted, setHosted] = createSignal<
		{ room: bridge.Room; hosting: bridge.Hosting } | undefined
	>();
	let [crew, setCrew] = createSignal<Crew | undefined>();
	let [drawer, setDrawer] = createSignal(props.drawer ?? false);

	/**
	 * Shows `next` in place of the machine on screen; Console reads its client
	 * once.
	 */
	let show = (next: machine.Live) => {
		setLive(undefined);
		flush();
		setLive(next);
	};

	let handedOff = (handed: { room: bridge.Room; data: Blob; to: string }) => {
		let { room } = handed;
		setCrew({ ...handed });
		let name = auth.user()?.login ?? "host";
		bridge.view(room, {
			name,
			client(c) {
				setCrew((cur) => cur && { ...cur, client: undefined });
				flush();
				setCrew((cur) => cur && { ...cur, client: c });
			},
		});
		let resumed: KernelInstance | undefined;
		bridge.follow(room, {
			resume: async (p) => (resumed = await machine.resume(p)),
			async hosting(h) {
				let local = await machine.attach(h.vm, {
					host: h.host,
					name,
					unkernel: h.unkernel,
					distro: h.distro,
				});
				setHosted({ room, hosting: h });
				setCrew(undefined);
				show({ local, booted: { vm: resumed!, activity: undefined } });
			},
		});
	};

	let resumeOwn = async () => {
		let c = crew();
		if (!c) return;
		let next = await machine.reopen(
			{ data: c.data, key: c.room.secret },
			{ network: props.origin === "own" && !!auth.user() },
		);
		c.room.close();
		setHosted(undefined);
		setCrew(undefined);
		show(next);
	};

	return (
		<Switch>
			<Match when={crew()}>
				{(c) => (
					<Show
						when={c().client}
						fallback={
							<p class="status crew-wait">
								<span class="led" data-state="thawing" />
								<strong>{c().to}</strong> is taking the machine
							</p>
						}
					>
						{(client) => (
							<Console
								client={client()}
								status={
									<span class="status">
										<span class="led" data-state="running" />
										<strong>{c().to}</strong> hosts
									</span>
								}
								actions={<RoomLink crew={c()} />}
								below={<Handed crew={c()} onResume={resumeOwn} />}
							/>
						)}
					</Show>
				)}
			</Match>
			<Match when={live()}>
				{(l) => (
					<Console
						client={l().local.client}
						status={
							<NetStatus
								activity={l().booted.activity}
								open={drawer()}
								onToggle={() => setDrawer(!drawer())}
							/>
						}
						below={
							<Show when={drawer()}>
								<Drawer
									activity={l().booted.activity}
									vm={l().booted.vm}
									signedIn={!!auth.user()}
									origin={props.origin}
									onClose={() => setDrawer(false)}
								/>
							</Show>
						}
						actions={
							<Actions
								local={l().local}
								hosted={hosted()}
								onMoved={props.onMoved}
								onHandedOff={handedOff}
							/>
						}
					/>
				)}
			</Match>
		</Switch>
	);
}
