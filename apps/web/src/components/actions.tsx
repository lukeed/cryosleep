import * as blackbox from "@cryosleep/blackbox";
import * as bridge from "@cryosleep/bridge";
import * as shuttle from "@cryosleep/shuttle";
import { createSignal, flush, Show } from "solid-js";

import * as auth from "../lib/auth";
import { API } from "../lib/config";
import * as machine from "../lib/machine";
import * as turnstile from "../lib/turnstile";
import { Sheet } from "./sheet";

import type { Local } from "../lib/machine";

type Panel = {
	label: string;
	title: string;
	body: string;
	link?: string;
	progress?: number;
	check?: boolean;
};

type Credentials = { token: string } | { turnstile: string };

function percent(done: number, total: number): number {
	return total ? Math.round((done / total) * 100) : 0;
}

/** Share, invite and move for a machine running in this tab. */
export function Actions(props: {
	local: Local;
	onMoved: (link: string) => void;
	onRoom?: (room: bridge.Room, hosting: bridge.Hosting) => void;
}) {
	let [panel, setPanel] = createSignal<Panel | undefined>();
	let [room, setRoom] = createSignal<bridge.Room | undefined>();
	let [busy, setBusy] = createSignal(false);
	let check: HTMLDivElement | undefined;

	let credentials = async (
		label: string,
		title: string,
	): Promise<Credentials> => {
		let token = await auth.token();
		if (token) return { token };
		setPanel({
			label,
			title,
			body: "Signed-out sharing is for demos: 25 MB per pod, 5 a day, gone after 24 hours. Sign in for more.",
			check: true,
		});
		flush();
		if (!check) throw new Error("The human check could not start");
		return { turnstile: await turnstile.challenge(check) };
	};

	let run = async (work: () => Promise<void>, label: string) => {
		if (busy()) return;
		setBusy(true);
		try {
			await work();
		} catch (err) {
			setPanel({
				label,
				title: "That did not work",
				body: err instanceof Error ? err.message : String(err),
			});
		} finally {
			setBusy(false);
		}
	};

	let share = () =>
		run(async () => {
			let creds = await credentials("blackbox", "Share this machine");
			setPanel({
				label: "blackbox",
				title: "Freezing a copy",
				body: "Your machine keeps running. The copy is encrypted here, then uploaded.",
				progress: 0,
			});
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
					setPanel({
						label: "blackbox",
						title: "Uploading",
						body: "Encrypted in this tab; the key stays in the link.",
						progress: percent(sent, total),
					}),
			});
			setPanel({
				label: "blackbox",
				title: "Copy is frozen",
				body: `Anyone with this link can thaw the machine exactly as it was. It expires ${new Date(shared.expires).toLocaleDateString()}.`,
				link: shared.url,
			});
		}, "blackbox");

	let invite = () =>
		run(async () => {
			let existing = room();
			if (existing)
				return void setPanel({
					label: "bridge",
					title: "Crew link",
					body: "People with this link share your terminals.",
					link: existing.link,
				});
			let creds = await credentials("bridge", "Invite crew");
			let name = auth.user()?.login ?? "host";
			let opened = await bridge.create({
				api: API,
				web: location.origin,
				name,
				...creds,
			});
			let hosting = bridge.serve(opened, props.local.vm, props.local.host);
			setRoom(opened);
			props.onRoom?.(opened, hosting);
			setPanel({
				label: "bridge",
				title: "Crew link",
				body: "People with this link share your terminals, live. The machine stays in this tab.",
				link: opened.link,
			});
		}, "bridge");

	let move = () =>
		run(async () => {
			let creds = await credentials("shuttle", "Move this machine");
			setPanel({
				label: "shuttle",
				title: "Freezing",
				body: "The machine stops here and travels as an encrypted pod.",
				progress: 0,
			});
			let sent = await shuttle.send(props.local.vm, {
				distro: machine.distro(),
				api: API,
				web: location.origin,
				...creds,
				progress: (done, total) =>
					setPanel({
						label: "shuttle",
						title: "In transit",
						body: "Uploading the encrypted pod.",
						progress: percent(done, total),
					}),
			});
			setPanel(undefined);
			props.onMoved(sent.url);
		}, "shuttle");

	return (
		<>
			<button class="button ghost" disabled={busy()} onClick={share}>
				Share
			</button>
			<button class="button ghost" disabled={busy()} onClick={invite}>
				{room() ? "Crew" : "Invite"}
			</button>
			<button class="button ghost" disabled={busy()} onClick={move}>
				Move
			</button>
			<Show when={panel()}>
				{(p) => (
					<Sheet
						label={p().label}
						title={p().title}
						body={p().body}
						link={p().link}
						onClose={() => setPanel(undefined)}
					>
						<Show when={p().progress !== undefined}>
							<div class="progress">
								<div style={{ width: `${p().progress}%` }} />
							</div>
						</Show>
						<Show when={p().check}>
							<div class="turnstile" ref={check} />
						</Show>
					</Sheet>
				)}
			</Show>
		</>
	);
}
