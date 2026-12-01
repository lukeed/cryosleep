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
	Menu,
	MenuContent,
	MenuGroup,
	MenuGroupLabel,
	MenuItem,
	MenuTrigger,
} from "@ui-sdk/solid/menu";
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
import { createSignal, For, Match, Show, Switch } from "solid-js";

import { Qr } from "./qr";
import { asking } from "../lib/agent";
import * as analytics from "../lib/analytics";
import * as auth from "../lib/auth";
import { API } from "../lib/config";
import { attempt } from "../lib/credentials";
import * as machine from "../lib/machine";
import * as limits from "../lib/limits";
import * as support from "../lib/support";

import type { Kept } from "@cryosleep/blackbox";
import type { Local } from "../lib/machine";

type Flow =
	| { stage: "idle" }
	| { stage: "working"; label: string; progress: number | null }
	| { stage: "done"; link: string; expires?: string }
	| { stage: "failed"; message: string };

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

/**
 * One slot in a popover that changes with the work: the action, its progress,
 * then the link and Copy.
 */
/** A link to hand on: a code to scan, the link, and Copy. */
export function CopyLink(props: {
	link: string;
	name: string;
	/** Leaves out the code, for a page that shows its own. */
	bare?: boolean;
}) {
	let copy = async () => {
		await navigator.clipboard.writeText(props.link);
		toast("Link copied");
	};
	return (
		<>
			<Show when={!props.bare}>
				<Qr text={props.link} label="Code to scan with a phone" />
			</Show>
			<div class="link-field">
				<Input
					class="input"
					readonly
					aria-label={props.name}
					value={props.link}
					data-agent-secret
					onFocus={(e) => e.currentTarget.select()}
				/>
				<Button class="button primary" onClick={copy}>
					Copy
				</Button>
			</div>
		</>
	);
}

function Slot(props: {
	flow: Flow;
	name: string;
	action: string;
	confirm: string;
	onAction: () => void;
}) {
	return (
		<>
			<Switch>
				<Match when={props.flow.stage === "working" && props.flow}>
					{(f) => <Working label={f().label} progress={f().progress} />}
				</Match>
				<Match when={props.flow.stage === "done" && props.flow}>
					{(f) => <CopyLink link={f().link} name={props.name} />}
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
	/** A crew room this machine already hosts, as when it was handed back here. */
	hosted?: { room: bridge.Room; hosting: bridge.Hosting };
	/** The machine left as a link; `kept` can resume it here too. */
	onMoved: (kept: Kept) => void;
	/**
	 * The machine went to another crew member; `data` is the pod it left as,
	 * sealed with the room secret.
	 */
	onHandedOff: (handed: { room: bridge.Room; data: Blob; to: string }) => void;
}) {
	let [share, setShare] = createSignal<Flow>(IDLE);
	let [invite, setInvite] = createSignal<Flow>(
		props.hosted ? { stage: "done", link: props.hosted.room.link } : IDLE,
	);
	let [moving, setMoving] = createSignal<Flow>(IDLE);
	let [room, setRoom] = createSignal<bridge.Room | undefined>(
		props.hosted?.room,
	);
	let hosting = props.hosted?.hosting;
	let [peers, setPeers] = createSignal<bridge.PeerInfo[]>(
		props.hosted?.room.peers() ?? [],
	);
	let [handing, setHanding] = createSignal<Flow>(IDLE);
	if (props.hosted) {
		let r = props.hosted.room;
		r.watch(() => setPeers(r.peers()));
	}
	let handover = () => {
		let f = handing();
		return f.stage === "working" ? f : undefined;
	};
	let [sharing, setSharing] = createSignal(false);
	let check!: HTMLDivElement;

	let transit = () => {
		let f = moving();
		return f.stage === "working" ? f : handover();
	};

	let keep =
		(set: (open: boolean) => void) =>
		(open: boolean, details: { cancel(): void }) => {
			if (!open && asking()) return details.cancel();
			set(open);
		};

	let freeze = async () => {
		try {
			setShare({ stage: "working", label: "Freezing", progress: null });
			let p = await shuttle.suspend(props.local.vm, {
				keep: true,
				distro: props.local.distro,
				unkernel: props.local.unkernel,
				title: "shared from cryosleep.dev",
			});
			let shared = await attempt(check, (creds) =>
				blackbox.share(p, {
					api: API,
					web: location.origin,
					...creds,
					progress: (sent, total) =>
						setShare({
							stage: "working",
							label: "Uploading",
							progress: percent(sent, total),
						}),
				}),
			);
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
			let opened = await attempt(check, (creds) =>
				bridge.create({
					api: API,
					web: location.origin,
					name: auth.user()?.login ?? "host",
					runs: support.machines(),
					...creds,
				}),
			);
			hosting = {
				...bridge.serve(opened, props.local.vm, props.local.host),
				distro: props.local.distro,
				unkernel: props.local.unkernel,
			};
			limits.watch(opened, () => {
				setRoom(undefined);
				setInvite(IDLE);
			});
			setRoom(opened);
			setPeers(opened.peers());
			opened.watch(() => setPeers(opened.peers()));
			setInvite({ stage: "done", link: opened.link });
			analytics.track("invite");
		} catch (err) {
			setInvite({ stage: "failed", message: message(err) });
		}
	};

	let move = async () => {
		try {
			setMoving({ stage: "working", label: "Freezing", progress: null });
			let sent: Kept | undefined;
			let failure: unknown;
			await shuttle.suspend(props.local.vm, {
				distro: props.local.distro,
				unkernel: props.local.unkernel,
				async hold(p) {
					try {
						sent = await attempt(check, (creds) =>
							blackbox.share(p, {
								api: API,
								web: location.origin,
								...creds,
								progress: (done, total) =>
									setMoving({
										stage: "working",
										label: "Uploading",
										progress: percent(done, total),
									}),
							}),
						);
						return "stop";
					} catch (err) {
						failure = err;
						return "continue";
					}
				},
			});
			if (!sent) throw failure;
			setMoving(IDLE);
			analytics.track("move");
			props.onMoved(sent);
		} catch (err) {
			setMoving(IDLE);
			toast("The machine did not move", { description: message(err) });
		}
	};

	let handoff = async (to: bridge.PeerInfo) => {
		let r = room();
		if (!r || !hosting) return;
		try {
			setHanding({ stage: "working", label: "Transferring", progress: null });
			let data = await bridge.handoff(r, hosting, to.id, {
				distro: props.local.distro,
				progress: (sent, total) =>
					setHanding({
						stage: "working",
						label: "Transferring",
						progress: percent(sent, total),
					}),
			});
			setHanding(IDLE);
			props.onHandedOff({ room: r, data, to: to.name });
		} catch (err) {
			setHanding(IDLE);
			toast("The machine stayed here", { description: message(err) });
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
						<PopoverTitle class="sheet-title">Share a copy</PopoverTitle>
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
							action="Create link"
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
						Invite
					</ToolbarButton>
					<PopoverContent class="sheet panel" align="end" collisionPadding={16}>
						<PopoverTitle class="sheet-title">Invite people</PopoverTitle>
						<PopoverDescription class="sheet-body">
							Anyone with the link can use this machine's terminals while this
							tab is open.
							<Show when={room() && limits.closes(room()!)}>
								{(at) =>
									` This free room holds ${room()!.limits.peers} people and closes at ${at()}; sign in for rooms that stay open.`
								}
							</Show>
						</PopoverDescription>
						<Slot
							flow={invite()}
							name="Invite link"
							action="Create invite link"
							confirm="Lets anyone with the link use this machine's terminals"
							onAction={crew}
						/>
					</PopoverContent>
				</Popover>
				<Show when={room() && peers().length && !handover()}>
					<Menu
						onAction={(id) => {
							let to = peers().find((p) => p.id === String(id));
							if (to) void handoff(to);
						}}
					>
						<ToolbarButton
							class="button ghost"
							render={(p) => <MenuTrigger {...p} />}
						>
							Transfer
						</ToolbarButton>
						<MenuContent class="menu panel transfer" align="end">
							<MenuGroup>
								<MenuGroupLabel class="label menu-label">
									Make host
								</MenuGroupLabel>
								<For each={peers()}>
									{(p) => (
										<MenuItem
											class="menu-item"
											value={p.id}
											disabled={!p.runs}
											data-agent-confirm={`Moves this machine to ${p.name}; it stops here once it runs there`}
										>
											<span
												class="led"
												data-state={p.runs ? "running" : undefined}
											/>
											{p.name}
											<Show when={!p.runs}>
												<span class="note">browser can't run it</span>
											</Show>
										</MenuItem>
									)}
								</For>
							</MenuGroup>
							<p class="menu-foot">
								It stops here once it runs for them. If that fails, it stays
								here.
							</p>
						</MenuContent>
					</Menu>
				</Show>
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
