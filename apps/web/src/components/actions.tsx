import * as blackbox from "@cryosleep/blackbox";
import * as bridge from "@cryosleep/bridge";
import * as shuttle from "@cryosleep/shuttle";
import { Portal } from "@solidjs/web";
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
import { Input } from "@ui-sdk/solid/input";
import {
	Popover,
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
import * as analytics from "../lib/analytics";
import * as auth from "../lib/auth";
import { API } from "../lib/config";
import * as machine from "../lib/machine";
import * as turnstile from "../lib/turnstile";

import type { Local } from "../lib/machine";

type Flow =
	| { stage: "idle" }
	| { stage: "working"; label: string; progress: number | null }
	| { stage: "done"; link: string; expires?: string }
	| { stage: "failed"; message: string };

type Credentials = { token: string } | { turnstile: string };

const IDLE: Flow = { stage: "idle" };

function percent(done: number, total: number): number {
	return total ? Math.round((done / total) * 100) : 0;
}

function day(iso: string): string {
	return new Date(iso).toLocaleDateString(undefined, {
		month: "short",
		day: "numeric",
	});
}

function message(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** The work as a progress bar the size of the button it replaced. */
function Working(props: { label: string; progress: number | null }) {
	return (
		<Progress class="button primary filling" value={props.progress}>
			<ProgressTrack class="filling-track">
				<ProgressIndicator class="filling-bar" />
			</ProgressTrack>
			<ProgressLabel class="filling-label">
				{props.progress === null
					? props.label
					: `${props.label} ${props.progress}%`}
			</ProgressLabel>
		</Progress>
	);
}

/** One slot in a popover that changes with the work: the action, its progress, then the link and Copy. */
function Slot(props: {
	flow: Flow;
	name: string;
	action: string;
	confirm: string;
	onAction: () => void;
}) {
	let copy = async (link: string) => {
		await navigator.clipboard.writeText(link);
		toast("Link copied");
	};
	return (
		<>
			<Switch>
				<Match when={props.flow.stage === "working" && props.flow}>
					{(f) => <Working label={f().label} progress={f().progress} />}
				</Match>
				<Match when={props.flow.stage === "done" && props.flow}>
					{(f) => (
						<div class="link-field">
							<Input
								class="input"
								readonly
								aria-label={props.name}
								value={f().link}
								data-agent-secret
								onFocus={(e) => e.currentTarget.select()}
							/>
							<Button class="button primary" onClick={() => copy(f().link)}>
								Copy
							</Button>
						</div>
					)}
				</Match>
				<Match when={true}>
					<Show when={props.flow.stage === "failed" && props.flow}>
						{(f) => <p class="error">{f().message}</p>}
					</Show>
					<Button
						class="button primary"
						data-agent-confirm={props.confirm}
						onClick={props.onAction}
					>
						{props.action}
					</Button>
				</Match>
			</Switch>
		</>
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
	let [sharing, setSharing] = createSignal(false);
	let check!: HTMLDivElement;

	let transit = () => {
		let f = moving();
		return f.stage === "working" ? f : undefined;
	};

	let keep =
		(set: (open: boolean) => void) =>
		(open: boolean, details: { cancel(): void }) => {
			if (!open && asking()) return details.cancel();
			set(open);
		};

	let credentials = async (): Promise<Credentials> => {
		let token = await auth.token();
		return token ? { token } : { turnstile: await turnstile.challenge(check) };
	};

	let freeze = async () => {
		try {
			setShare({ stage: "working", label: "Checking", progress: null });
			let creds = await credentials();
			setShare({ stage: "working", label: "Freezing", progress: null });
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
			setShare({ stage: "done", link: shared.url, expires: shared.expires });
			analytics.track("share", { signed_in: !!auth.user() });
			if (!sharing())
				toast("Copy is frozen", { description: "Open Share for its link." });
		} catch (err) {
			setShare({ stage: "failed", message: message(err) });
		}
	};

	let crew = async () => {
		try {
			setInvite({ stage: "working", label: "Opening", progress: null });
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
			setInvite({ stage: "done", link: opened.link });
			analytics.track("invite");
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
			analytics.track("move");
			props.onMoved(sent.url);
		} catch (err) {
			setMoving(IDLE);
			toast("The machine did not move", { description: message(err) });
		}
	};

	return (
		<>
			<Show when={transit()}>
				{(f) => (
					<div class="moving">
						<Working label={f().label} progress={f().progress} />
					</div>
				)}
			</Show>
			<Toolbar class="toolbar" aria-label="Machine actions">
				<Popover onOpenChange={keep(setSharing)}>
					<ToolbarButton
						class="button ghost"
						render={(p) => <PopoverTrigger {...p} />}
					>
						Share
					</ToolbarButton>
					<PopoverContent class="sheet panel" align="end" collisionPadding={16}>
						<PopoverTitle class="sheet-title">Share a frozen copy</PopoverTitle>
						<PopoverDescription class="sheet-body">
							{(() => {
								let f = share();
								return f.stage === "done" && f.expires
									? `Anyone with the link can open it, files included, until ${day(f.expires)}.`
									: "Anyone with the link can open it, files included. This machine keeps running.";
							})()}
						</PopoverDescription>
						<Slot
							flow={share()}
							name="Share link"
							action="Freeze a copy"
							confirm="Uploads an encrypted copy of this machine and makes a link anyone can open"
							onAction={freeze}
						/>
					</PopoverContent>
				</Popover>
				<Popover onOpenChange={keep(() => {})}>
					<ToolbarButton
						class="button ghost"
						render={(p) => <PopoverTrigger {...p} />}
					>
						{room() ? "Crew" : "Invite"}
					</ToolbarButton>
					<PopoverContent class="sheet panel" align="end" collisionPadding={16}>
						<PopoverTitle class="sheet-title">Invite crew</PopoverTitle>
						<PopoverDescription class="sheet-body">
							Anyone with the link can use this machine's terminals while this
							tab is open.
						</PopoverDescription>
						<Slot
							flow={invite()}
							name="Crew link"
							action="Open a crew room"
							confirm="Lets anyone with the link use this machine's terminals"
							onAction={crew}
						/>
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
						<AlertDialogTitle class="sheet-title">
							Move this machine?
						</AlertDialogTitle>
						<AlertDialogDescription class="sheet-body">
							It stops in this tab and continues wherever you open the link.
						</AlertDialogDescription>
						<div class="row">
							<AlertDialogClose class="button ghost">Cancel</AlertDialogClose>
							<AlertDialogClose
								class="button primary"
								value="confirm"
								data-agent-confirm="Stops this machine here and uploads it as a link"
							>
								Stop and move
							</AlertDialogClose>
						</div>
					</AlertDialogContent>
				</AlertDialog>
			</Toolbar>
			<Portal>
				<div class="check-float" ref={check} />
			</Portal>
		</>
	);
}
