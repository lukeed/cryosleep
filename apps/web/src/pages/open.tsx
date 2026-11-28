import * as blackbox from "@cryosleep/blackbox";
import * as shuttle from "@cryosleep/shuttle";
import { createSignal, Match, onSettled, Show, Switch } from "solid-js";

import { Actions } from "../components/actions";
import { Console } from "../components/console";
import { API, KERNEL } from "../lib/config";
import * as machine from "../lib/machine";

import type { Info } from "@cryosleep/blackbox";
import type { Local } from "../lib/machine";

function size(bytes: number): string {
	return bytes > 1048576
		? `${(bytes / 1048576).toFixed(1)} MiB`
		: `${Math.ceil(bytes / 1024)} KiB`;
}

/** /b/<id>#key: a frozen machine someone shared. Shows what it is, then thaws it. */
export function Open() {
	let [info, setInfo] = createSignal<Info | undefined>();
	let [error, setError] = createSignal("");
	let [progress, setProgress] = createSignal<number | undefined>();
	let [local, setLocal] = createSignal<Local | undefined>();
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
		try {
			let p = await blackbox.open(location.href, {
				api: API,
				progress: (got, total) =>
					setProgress(total ? Math.round((got / total) * 100) : 0),
			});
			let vm = await shuttle.resume(p, {
				kernel: KERNEL,
				distro:
					machine.distro().url === p.manifest.distro?.url
						? undefined
						: p.manifest.distro?.url,
			});
			let l = await machine.attach(vm);
			await l.host.adopt(p.manifest.sessions);
			setLocal(l);
		} catch (err) {
			setProgress(undefined);
			setError(err instanceof Error ? err.message : String(err));
		}
	};

	return (
		<Switch>
			<Match when={local()}>
				{(l) => (
					<main class="shell machine-page">
						<div class="panel">
							<Console
								client={l().client}
								actions={
									<Actions local={l()} onMoved={(link) => setMoved(link)} />
								}
							/>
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
						<Show when={progress() !== undefined}>
							<div class="progress">
								<div style={{ width: `${progress()}%` }} />
							</div>
							<span class="label">
								{progress() === 100 ? "thawing" : `downloading ${progress()}%`}
							</span>
						</Show>
						<Show when={error()}>
							<p class="error">{error()}</p>
						</Show>
						<div style={{ display: "flex", gap: "10px", "margin-top": "8px" }}>
							<button
								class="button primary"
								disabled={!info() || progress() !== undefined}
								onClick={thaw}
							>
								Thaw
							</button>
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
