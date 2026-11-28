import { Button } from "@ui-sdk/solid/button";
import { createSignal, For, lazy, Loading, Match, Switch } from "solid-js";

const Console = lazy(() => import("../components/console"), {
	export: "Console",
});
const Actions = lazy(() => import("../components/actions"), {
	export: "Actions",
});

import type { Local } from "../lib/machine";

const CREW = [
	{
		name: "pod",
		state: "frozen",
		text: "A running machine as one encrypted file: memory, processes and terminals, sealed in your browser.",
	},
	{
		name: "blackbox",
		state: "frozen",
		text: "Send a bug as a link, not as steps. Whoever opens it gets the machine exactly as you left it.",
	},
	{
		name: "shuttle",
		state: "thawing",
		text: "Start on your laptop, continue on your phone. The machine moves, mid-command.",
	},
	{
		name: "bridge",
		state: "running",
		text: "One machine, many people at the keyboard. Peer to peer, with the host role passed hand to hand.",
	},
	{
		name: "intercom",
		state: "running",
		text: "Every terminal shared live: late joiners see the scrollback, and the size fits the smallest screen.",
	},
	{
		name: "preflight",
		state: "frozen",
		text: "Every pull request gets a machine with the branch already built. Reviewers run it instead of reading it.",
	},
];

/** The front page: what cryosleep is, and a capsule that thaws into a real machine. */
export function Landing() {
	let [state, setState] = createSignal<
		"frozen" | "thawing" | "running" | "moved" | "error"
	>("frozen");
	let [stage, setStage] = createSignal("standing by");
	let [local, setLocal] = createSignal<Local | undefined>();
	let [moved, setMoved] = createSignal<string | undefined>();
	let [error, setError] = createSignal("");

	let thaw = async () => {
		setState("thawing");
		try {
			let machine = await import("../lib/machine");
			let vm = await machine.boot((s) => setStage(s));
			setStage("crew awake");
			setLocal(await machine.attach(vm));
			setState("running");
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
			setState("error");
		}
	};

	return (
		<main class="shell">
			<section class="hero">
				<div>
					<span class="label reveal">
						Linux in a tab · real kernel · no server
					</span>
					<h1 class="reveal">
						A running machine is a <em>file you can send.</em>
					</h1>
					<p class="lede reveal">
						Boot Alpine Linux right here, then freeze it into a link, move it to
						another device, or put a crew at the keyboard. Everything runs in
						your browser.
					</p>
					<div class="reveal" style={{ display: "flex", gap: "10px" }}>
						<Button
							class="button primary"
							disabled={state() !== "frozen"}
							onClick={thaw}
						>
							Thaw a machine
						</Button>
						<a class="button" href="#crew">
							Meet the crew
						</a>
					</div>
				</div>
				<div class="capsule panel reveal" data-state={state()}>
					<Switch>
						<Match when={local()}>
							{(l) => (
								<Console
									client={l().client}
									actions={
										<Actions
											local={l()}
											onMoved={(link) => (setMoved(link), setState("moved"))}
										/>
									}
								/>
							)}
						</Match>
					</Switch>
					<div class="frost">
						<div class="crystals" />
						<div class="pod-card">
							<span class="label">pod 01 · alpine 3.24 · 512 MiB</span>
							<span class="status">
								<span
									class="led"
									data-state={
										state() === "error"
											? "error"
											: state() === "moved"
												? "frozen"
												: state()
									}
								/>
								<strong>{state() === "moved" ? "in transit" : stage()}</strong>
							</span>
							<Switch>
								<Match when={state() === "frozen"}>
									<Button
										class="button primary"
										aria-label="Thaw pod 01"
										onClick={thaw}
									>
										Thaw
									</Button>
								</Match>
								<Match when={state() === "moved"}>
									<a class="button primary" href={moved()}>
										Open where it landed
									</a>
								</Match>
								<Match when={state() === "error"}>
									<p class="error" style={{ "max-width": "360px" }}>
										{error()}
									</p>
								</Match>
							</Switch>
						</div>
					</div>
				</div>
			</section>
			<div class="section-head" id="crew">
				<h2>Crew manifest</h2>
				<span class="label">6 aboard</span>
			</div>
			<section class="manifest">
				<For each={CREW}>
					{(c) => (
						<article>
							<span class="label">@cryosleep/{c.name}</span>
							<h3>
								<span class="led" data-state={c.state} />
								{c.name}
							</h3>
							<p>{c.text}</p>
						</article>
					)}
				</For>
			</section>
			<footer>
				<span>cryosleep.dev</span>
				<span>
					built on <a href="https://github.com/pithings/unkernel">unkernel</a>
				</span>
			</footer>
		</main>
	);
}
