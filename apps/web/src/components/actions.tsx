import * as blackbox from "@cryosleep/blackbox";
import * as bridge from "@cryosleep/bridge";
import * as shuttle from "@cryosleep/shuttle";
import {
	AlertDialog,
	AlertDialogBackdrop,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@ui-sdk/solid/alert-dialog";
import { Button } from "@ui-sdk/solid/button";
import { Field, FieldLabel } from "@ui-sdk/solid/field";
import { Input } from "@ui-sdk/solid/input";
import {
	Popover,
	PopoverClose,
	PopoverContent,
	PopoverDescription,
	PopoverTitle,
	PopoverTrigger,
} from "@ui-sdk/solid/popover";
import {
	Progress,
	ProgressIndicator,
	ProgressLabel,
	ProgressTrack,
} from "@ui-sdk/solid/progress";
import { toast } from "@ui-sdk/solid/toast";
import { Toolbar, ToolbarButton } from "@ui-sdk/solid/toolbar";
import { createSignal, Match, Show, Switch } from "solid-js";

import { asking } from "../lib/agent";
import * as auth from "../lib/auth";
import { API } from "../lib/config";
import * as machine from "../lib/machine";
import * as turnstile from "../lib/turnstile";

import type { Local } from "../lib/machine";

type Flow =
	| { stage: "idle" }
	| { stage: "working"; label: string; progress: number | null }
	| { stage: "done"; link: string; note: string }
	| { stage: "failed"; message: string };

type Credentials = { token: string } | { turnstile: string };

const IDLE: Flow = { stage: "idle" };

function percent(done: number, total: number): number {
	return total ? Math.round((done / total) * 100) : 0;
}

function keepWhileAsking(open: boolean, details: { cancel(): void }): void {
	if (!open && asking()) details.cancel();
}

function message(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** The work and its result inside a popover: a progress bar, the link, or the error. */
function Outcome(props: { flow: Flow; name: string }) {
	let copy = async (link: string) => {
		await navigator.clipboard.writeText(link);
		toast("Link copied", {
			description: "Anyone with it can open the machine.",
		});
	};
	return (
		<Switch>
			<Match when={props.flow.stage === "working" && props.flow}>
				{(f) => (
					<Progress class="progress" value={f().progress}>
						<ProgressLabel class="label">{f().label}</ProgressLabel>
						<ProgressTrack class="progress-track">
							<ProgressIndicator class="progress-fill" />
						</ProgressTrack>
					</Progress>
				)}
			</Match>
			<Match when={props.flow.stage === "done" && props.flow}>
				{(f) => (
					<>
						<Field class="field">
							<FieldLabel class="label">{props.name}</FieldLabel>
							<div class="link-field">
								<Input
									class="input"
									readonly
									value={f().link}
									data-agent-secret
									onFocus={(e) => e.currentTarget.select()}
								/>
								<Button class="button primary" onClick={() => copy(f().link)}>
									Copy {props.name.toLowerCase()}
								</Button>
							</div>
						</Field>
						<p class="hint">{f().note}</p>
					</>
				)}
			</Match>
			<Match when={props.flow.stage === "failed" && props.flow}>
				{(f) => <p class="error">{f().message}</p>}
			</Match>
		</Switch>
	);
}

/** Share, invite and move for a machine running in this tab. */
export function Actions(props: {
	local: Local;
	onMoved: (link: string) => void;
	onRoom?: (room: bridge.Room, hosting: bridge.Hosting) => void;
}) {
	let [share, setShare] = createSignal<Flow>(IDLE);
	let [invite, setInvite] = createSignal<Flow>(IDLE);
	let [moving, setMoving] = createSignal<Flow>(IDLE);
	let [room, setRoom] = createSignal<bridge.Room | undefined>();
	let check!: HTMLDivElement;

	let credentials = async (): Promise<Credentials> => {
		let token = await auth.token();
		return token ? { token } : { turnstile: await turnstile.challenge(check) };
	};

	let freeze = async () => {
		try {
			setShare({ stage: "working", label: "Checking", progress: null });
			let creds = await credentials();
			setShare({ stage: "working", label: "Freezing a copy", progress: null });
			let p = await shuttle.suspend(props.local.vm, {
				keep: true,
				distro: machine.distro(),
				title: "shared from cryosleep.dev",
			});
			let shared = await blackbox.share(p, {
				api: API,
				web: location.origin,
				...creds,
				progress: (sent, total) =>
					setShare({
						stage: "working",
						label: "Uploading",
						progress: percent(sent, total),
					}),
			});
			toast("Copy is frozen", { description: "Open Share to copy its link." });
			setShare({
				stage: "done",
				link: shared.url,
				note: `It melts ${new Date(shared.expires).toLocaleDateString()}. The key is in the link, never on our servers.`,
			});
		} catch (err) {
			setShare({ stage: "failed", message: message(err) });
		}
	};

	let crew = async () => {
		try {
			setInvite({ stage: "working", label: "Opening a room", progress: null });
			let creds = await credentials();
			let opened = await bridge.create({
				api: API,
				web: location.origin,
				name: auth.user()?.login ?? "host",
				...creds,
			});
			let hosting = bridge.serve(opened, props.local.vm, props.local.host);
			setRoom(opened);
			props.onRoom?.(opened, hosting);
			setInvite({
				stage: "done",
				link: opened.link,
				note: "The machine stays in this tab; your crew shares its terminals, peer to peer.",
			});
		} catch (err) {
			setInvite({ stage: "failed", message: message(err) });
		}
	};

	let move = async () => {
		try {
			setMoving({ stage: "working", label: "Checking", progress: null });
			let creds = await credentials();
			setMoving({ stage: "working", label: "Freezing", progress: null });
			let sent = await shuttle.send(props.local.vm, {
				distro: machine.distro(),
				api: API,
				web: location.origin,
				...creds,
				progress: (done, total) =>
					setMoving({
						stage: "working",
						label: "In transit",
						progress: percent(done, total),
					}),
			});
			setMoving(IDLE);
			props.onMoved(sent.url);
		} catch (err) {
			setMoving(IDLE);
			toast("The machine did not move", { description: message(err) });
		}
	};

	return (
		<>
			<Show when={moving().stage === "working"}>
				<div class="moving">
					<Outcome flow={moving()} name="Move link" />
				</div>
			</Show>
			<Toolbar class="toolbar" aria-label="Machine actions">
				<Popover onOpenChange={keepWhileAsking}>
					<ToolbarButton
						class="button ghost"
						render={(p) => <PopoverTrigger {...p} />}
					>
						Share
					</ToolbarButton>
					<PopoverContent class="sheet panel" align="end">
						<span class="label">blackbox</span>
						<PopoverTitle class="sheet-title">Share this machine</PopoverTitle>
						<PopoverDescription class="sheet-body">
							A frozen copy, exactly as it is now. Your machine keeps running.
						</PopoverDescription>
						<Show when={share().stage === "idle" || share().stage === "failed"}>
							<Button
								class="button primary"
								data-agent-confirm="Uploads an encrypted copy of this machine and makes a link anyone can open"
								onClick={freeze}
							>
								Freeze a copy
							</Button>
						</Show>
						<Outcome flow={share()} name="Share link" />
						<div class="row">
							<PopoverClose class="button ghost">Close</PopoverClose>
						</div>
					</PopoverContent>
				</Popover>
				<Popover onOpenChange={keepWhileAsking}>
					<ToolbarButton
						class="button ghost"
						render={(p) => <PopoverTrigger {...p} />}
					>
						{room() ? "Crew" : "Invite"}
					</ToolbarButton>
					<PopoverContent class="sheet panel" align="end">
						<span class="label">bridge</span>
						<PopoverTitle class="sheet-title">Invite crew</PopoverTitle>
						<PopoverDescription class="sheet-body">
							People with the link share your terminals, live.
						</PopoverDescription>
						<Show
							when={
								!room() &&
								(invite().stage === "idle" || invite().stage === "failed")
							}
						>
							<Button
								class="button primary"
								data-agent-confirm="Lets anyone with the link use this machine's terminals"
								onClick={crew}
							>
								Open a crew room
							</Button>
						</Show>
						<Outcome flow={invite()} name="Crew link" />
						<div class="row">
							<PopoverClose class="button ghost">Close</PopoverClose>
						</div>
					</PopoverContent>
				</Popover>
				<AlertDialog
					onOpenChange={(open, details) =>
						!open && details.returnValue === "confirm" && void move()
					}
				>
					<ToolbarButton
						class="button ghost"
						render={(p) => <AlertDialogTrigger {...p} />}
					>
						Move
					</ToolbarButton>
					<AlertDialogBackdrop class="backdrop" />
					<AlertDialogContent class="sheet panel dialog">
						<span class="label">shuttle</span>
						<AlertDialogTitle class="sheet-title">
							Move this machine?
						</AlertDialogTitle>
						<AlertDialogDescription class="sheet-body">
							It stops here and travels as an encrypted link. Open the link
							anywhere to carry on exactly where it stopped.
						</AlertDialogDescription>
						<div class="row">
							<AlertDialogClose class="button ghost">
								Stay here
							</AlertDialogClose>
							<AlertDialogClose
								class="button primary"
								value="confirm"
								data-agent-confirm="Stops this machine here and uploads it as a link"
							>
								Freeze and move
							</AlertDialogClose>
						</div>
					</AlertDialogContent>
				</AlertDialog>
			</Toolbar>
			<div class="turnstile-slot" ref={check} />
		</>
	);
}
