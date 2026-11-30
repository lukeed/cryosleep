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
	For,
	lazy,
	Loading,
	Match,
	onSettled,
	Show,
	Switch,
} from "solid-js";

import { DemoHead } from "../components/demo-head";
import { Info } from "../components/info";
import { Moved } from "../components/moved";
import { Unsupported } from "../components/unsupported";
import * as analytics from "../lib/analytics";
import * as auth from "../lib/auth";
import * as demos from "../lib/demos";
import * as support from "../lib/support";
import * as leave from "../lib/leave";
import { API, KERNEL } from "../lib/config";

import type { Info as Details, Options } from "@cryosleep/blackbox";
import type { Pod } from "@cryosleep/pod";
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

/** What each row of a pod's details means, for its info button. */
const HELP = {
	distro:
		"The Linux it runs. Its files come from this site; the pod holds only what changed.",
	memory:
		"The machine's RAM. This tab sets that much aside while the machine runs, and frees it when you close the tab.",
	size: "What you download to thaw it: memory and changed files, compressed and encrypted.",
	frozen: "When its owner froze it.",
	melts: "When the link stops working and the pod is deleted for good.",
};

type Fact = { term: string; value: string; help: string };

function Facts(props: { rows: Fact[] }) {
	return (
		<dl>
			<For each={props.rows}>
				{(r) => (
					<>
						<dt>
							{r.term}
							<Info term={r.term} text={r.help} />
						</dt>
						<dd>{r.value}</dd>
					</>
				)}
			</For>
		</dl>
	);
}

function size(bytes: number): string {
	return bytes > 1048576
		? `${(bytes / 1048576).toFixed(1)} MiB`
		: `${Math.ceil(bytes / 1024)} KiB`;
}

/** What the page shows before a thaw, and where the pod comes from. */
type Source = {
	label: string;
	heading: string;
	body: string;
	/** The analytics `from` of a thaw. */
	from: string;
	load(progress: Options["progress"]): Promise<Pod>;
};

/** A demo the site serves itself, at /d/<name>. */
function demo(d: demos.Demo & demos.Page, name: string): Source {
	return {
		label: d.label,
		heading: d.heading,
		body: d.body,
		from: `demo:${name}`,
		load: (progress) => blackbox.load(`/demos/${d.file}`, d.key, { progress }),
	};
}

/** A pod someone shared, at /b/<id>#key. */
const LINK: Source = {
	label: "blackbox · frozen machine",
	heading: "Someone sent you a machine",
	body: "It thaws in this tab exactly as it was frozen: files, running programs and terminals. Nothing is installed on your computer.",
	from: "link",
	load: (progress) => blackbox.open(location.href, { api: API, progress }),
};

/**
 * /b/<id>#key, a frozen machine someone shared, or /d/<name>, a demo. Shows
 * what it is, then thaws it.
 */
export function Open() {
	let found = demos.find(location.pathname);
	let source = found ? demo(found, location.pathname.slice(3)) : LINK;
	let [info, setInfo] = createSignal<Details | undefined>();
	let [error, setError] = createSignal("");
	let [progress, setProgress] = createSignal<number | null | undefined>();
	let [live, setLive] = createSignal<
		{ local: Local; booted: Booted } | undefined
	>();
	let [drawer, setDrawer] = createSignal(true);
	let release = () => {};
	let [moved, setMoved] = createSignal<string | undefined>();
	let parsed = blackbox.parse(location.href);
	let runs = support.machines();

	onSettled(() => {
		if (found) return;
		if (location.pathname.startsWith("/d/"))
			return void setError(
				"There is no demo by that name. The front page lists them all.",
			);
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
			let tools = import("../lib/machine");
			let p = await source.load((got, total) =>
				setProgress(total ? Math.round((got / total) * 100) : null),
			);
			setProgress(null);
			let machine = await tools;
			let link =
				p.snapshot.devices?.network !== undefined
					? machine.network(false)
					: undefined;
			let vm = await machine.resume(p, { kernel, net: link?.device });
			let l = await machine.attach(vm);
			await l.host.adopt(p.manifest.sessions);
			analytics.track("thaw", {
				from: source.from,
				distro: p.manifest.distro?.name ?? "base",
			});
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
						<Show when={found}>
							{(d) => (
								<DemoHead
									label={d().label}
									heading={d().heading}
									steps={d().steps}
								/>
							)}
						</Show>
						<Show
							when={moved()}
							fallback={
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
							}
						>
							{(link) => <Moved link={link()} />}
						</Show>
					</main>
				)}
			</Match>
			<Match when={true}>
				<main class="shell center">
					<section class="card panel">
						<span class="label">{source.label}</span>
						<h2>{source.heading}</h2>
						<p>{source.body}</p>
						<Show when={found}>
							{(d) => (
								<Facts
									rows={[
										{ term: "distro", value: d().distro, help: HELP.distro },
										{
											term: "memory",
											value: `${d().memory} MiB`,
											help: HELP.memory,
										},
										{
											term: "pod size",
											value: size(d().size),
											help: HELP.size,
										},
									]}
								/>
							)}
						</Show>
						<Show when={info()}>
							{(i) => (
								<Facts
									rows={[
										{
											term: "distro",
											value: i().public.distro ?? "base shell",
											help: HELP.distro,
										},
										{
											term: "memory",
											value: `${i().public.memory} MiB`,
											help: HELP.memory,
										},
										{
											term: "pod size",
											value: size(i().size),
											help: HELP.size,
										},
										{
											term: "frozen",
											value: new Date(i().created).toLocaleString(),
											help: HELP.frozen,
										},
										{
											term: "melts",
											value: new Date(i().expires).toLocaleString(),
											help: HELP.melts,
										},
									]}
								/>
							)}
						</Show>
						<Show when={runs} fallback={<Unsupported />}>
							<p class="consequence">
								A machine always thaws with network disabled.
								<br />
								You may enable network after thawing, if desired.
							</p>
						</Show>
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
								disabled={
									!runs || (!found && !info()) || progress() !== undefined
								}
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
