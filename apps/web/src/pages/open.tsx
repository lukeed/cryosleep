import * as blackbox from "@cryosleep/blackbox";
import { Button } from "@ui-sdk/solid/button";
import {
	Progress,
	ProgressIndicator,
	ProgressLabel,
	ProgressTrack,
} from "@ui-sdk/solid/progress";
import {
	createSignal,
	lazy,
	Loading,
	Match,
	onSettled,
	Show,
	Switch,
} from "solid-js";

import * as analytics from "../lib/analytics";
import * as auth from "../lib/auth";
import * as leave from "../lib/leave";
import { API, DISTROS, KERNEL } from "../lib/config";

import type { Info } from "@cryosleep/blackbox";
import type { Booted, Local } from "../lib/machine";

const Console = lazy(() => import("../components/console"), {
	export: "Console",
});
const Actions = lazy(() => import("../components/actions"), {
	export: "Actions",
});
const NetStatus = lazy(() => import("../components/activity"), {
	export: "NetStatus",
});
const Drawer = lazy(() => import("../components/activity"), {
	export: "Drawer",
});

function size(bytes: number): string {
	return bytes > 1048576
		? `${(bytes / 1048576).toFixed(1)} MiB`
		: `${Math.ceil(bytes / 1024)} KiB`;
}

/** /b/<id>#key: a frozen machine someone shared. Shows what it is, then thaws it. */
export function Open() {
	let [info, setInfo] = createSignal<Info | undefined>();
	let [error, setError] = createSignal("");
	let [progress, setProgress] = createSignal<number | null | undefined>();
	let [live, setLive] = createSignal<
		{ local: Local; booted: Booted } | undefined
	>();
	let [drawer, setDrawer] = createSignal(true);
	let release = () => {};
	let [moved, setMoved] = createSignal<string | undefined>();
	let parsed = blackbox.parse(location.href);

	onSettled(() => {
		if (!parsed)
			return void setError(
				"This link is missing its key. Ask for the whole link, including the part after #.",
			);
		blackbox
			.info(parsed.id, { api: API })
			.then(setInfo)
			.catch(() =>
				setError("This pod is gone: it expired, or its owner deleted it."),
			);
	});

	let thaw = async () => {
		setProgress(0);
		setError("");
		try {
			let kernel = WebAssembly.compileStreaming(fetch(KERNEL));
			let tools = Promise.all([
				import("../lib/machine"),
				import("@cryosleep/shuttle"),
			]);
			let p = await blackbox.open(location.href, {
				api: API,
				progress: (got, total) =>
					setProgress(total ? Math.round((got / total) * 100) : null),
			});
			let name = p.manifest.distro?.name;
			if (name !== undefined && !DISTROS.some((d) => d === name))
				throw new Error(
					`This machine runs ${name}, which this site cannot thaw.`,
				);
			setProgress(null);
			let [machine, shuttle] = await tools;
			let link =
				p.snapshot.devices?.network !== undefined
					? machine.network(false)
					: undefined;
			let vm = await shuttle.resume(p, {
				kernel: await kernel,
				distro: name ? `/distros/${name}.erofs` : undefined,
				net: link?.device,
			});
			let l = await machine.attach(vm);
			await l.host.adopt(p.manifest.sessions);
			analytics.track("thaw", { from: "link", distro: name ?? "base" });
			setLive({ local: l, booted: { vm, activity: link?.activity } });
			release = leave.hold();
		} catch (err) {
			setProgress(undefined);
			setError(err instanceof Error ? err.message : String(err));
		}
	};

	return (
		<Switch>
			<Match when={live()}>
				{(l) => (
					<main class="shell machine-page">
						<div class="panel">
							<Loading>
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
												origin="link"
												onClose={() => setDrawer(false)}
											/>
										</Show>
									}
									actions={
										<Actions
											local={l().local}
											onMoved={(link) => {
												release();
												setMoved(link);
											}}
										/>
									}
								/>
							</Loading>
						</div>
						<Show when={moved()}>
							<p class="status" style={{ "margin-top": "10px" }}>
								<span class="led" data-state="frozen" /> Moved.{" "}
								<a href={moved()}>Open it where it landed</a>
							</p>
						</Show>
					</main>
				)}
			</Match>
			<Match when={true}>
				<main class="shell center">
					<section class="card panel">
						<span class="label">blackbox · frozen machine</span>
						<h2>Someone sent you a machine</h2>
						<p>
							It thaws in this tab exactly as it was frozen: files, running
							programs and terminals. Nothing is installed on your computer.
						</p>
						<Show when={info()}>
							{(i) => (
								<dl>
									<dt>distro</dt>
									<dd>{i().public.distro ?? "base shell"}</dd>
									<dt>memory</dt>
									<dd>{i().public.memory} MiB</dd>
									<dt>pod size</dt>
									<dd>{size(i().size)}</dd>
									<dt>frozen</dt>
									<dd>{new Date(i().created).toLocaleString()}</dd>
									<dt>melts</dt>
									<dd>{new Date(i().expires).toLocaleString()}</dd>
								</dl>
							)}
						</Show>
						<p class="consequence">
							A machine always thaws with network disabled.
							<br />
							You may enable network after thawing, if desired.
						</p>
						<Show when={progress() !== undefined}>
							<Progress class="progress" value={progress() ?? null}>
								<ProgressLabel class="label">
									{progress() === null ? "Thawing" : "Downloading"}
								</ProgressLabel>
								<ProgressTrack class="progress-track">
									<ProgressIndicator class="progress-fill" />
								</ProgressTrack>
							</Progress>
						</Show>
						<Show when={error()}>
							<p class="error">{error()}</p>
						</Show>
						<div class="row start">
							<Button
								class="button primary"
								disabled={!info() || progress() !== undefined}
								onClick={thaw}
							>
								Thaw
							</Button>
							<a class="button ghost" href="/">
								What is this?
							</a>
						</div>
					</section>
				</main>
			</Match>
		</Switch>
	);
}
