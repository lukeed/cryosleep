import { Button } from "@ui-sdk/solid/button";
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

import * as analytics from "../lib/analytics";
import * as auth from "../lib/auth";
import * as leave from "../lib/leave";
import { Qr } from "../components/qr";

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

import type { Booted, Local } from "../lib/machine";

/** The packages behind the site. Each card opens a working demo of its package. */
const CREW = [
	{
		name: "pod",
		text: "A running machine as one encrypted file: memory, processes and terminals, sealed in your browser.",
		href: "/d/pod",
		try: "Thaw a machine frozen mid-command",
	},
	{
		name: "blackbox",
		text: "Send a bug as a link, not as steps. Whoever opens it gets the machine exactly as you left it.",
		href: "/d/blackbox",
		try: "Open a bug someone sent",
	},
	{
		name: "shuttle",
		text: "Start on your laptop, continue on your phone. The machine moves, mid-command.",
		href: "/?try=move",
		try: "Move a machine to your phone",
	},
	{
		name: "bridge",
		text: "One machine, many people at the keyboard. Peer to peer, with the host role passed hand to hand.",
		href: "/crew",
		try: "Hand a machine to a second seat",
	},
	{
		name: "intercom",
		text: "Every terminal shared live: late joiners see the scrollback, and the size fits the smallest screen.",
		href: "/crew",
		try: "Share terminals between two seats",
	},
	{
		name: "preflight",
		text: "Every pull request gets a machine with the branch already built. Reviewers run it instead of reading it.",
		href: "/d/preflight",
		try: "Open the machine a pull request got",
	},
];

const BEATS = [
	{ icon: "frozen", verb: "Freeze", rest: "it mid-command." },
	{ icon: "transit", verb: "Send", rest: "it as a link." },
	{ icon: "running", verb: "Thaw", rest: "it on another device." },
];

const POD = {
	frozen: "frozen",
	thawing: "thaw",
	running: "thaw",
	moved: "transit",
	error: "frozen",
} as const;

const GLINTS = 9;

/** A seeded number from 0 to 1 for `n`, the same on every visit. */
function hash(n: number): number {
	n = n ^ 61 ^ (n >>> 16);
	n = n + (n << 3);
	n ^= n >>> 4;
	n = Math.imul(n, 0x27d4eb2d);
	return ((n ^ (n >>> 15)) >>> 0) / 4294967296;
}

/** Points of frost that glint in three stepped frames, never together. Still under reduced motion, paused off screen. */
function Glints() {
	let box!: HTMLDivElement;
	onSettled(() => {
		let dots = [...box.children].filter((e) => e instanceof HTMLElement);
		if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
			for (let d of dots) d.dataset.frame = "1";
			return;
		}
		let seen = true;
		let watch = new IntersectionObserver(
			(e) => (seen = e.some((x) => x.isIntersecting)),
		);
		watch.observe(box);
		let raf = 0;
		let frame = (t: number) => {
			raf = requestAnimationFrame(frame);
			if (!seen || document.hidden) return;
			let step = Math.floor(t / 140);
			dots.forEach((d, k) => {
				let period = 24 + Math.floor(hash(k * 31 + 9) * 20);
				let at = (step + Math.floor(hash(k * 17 + 3) * period)) % period;
				d.dataset.frame = at < 3 ? String([1, 3, 2][at]) : "0";
			});
		};
		raf = requestAnimationFrame(frame);
		return () => {
			cancelAnimationFrame(raf);
			watch.disconnect();
		};
	});
	return (
		<div class="glints" ref={box} aria-hidden="true">
			<For each={Array.from({ length: GLINTS }, (_, k) => k)}>
				{(k) => (
					<i
						class="glint"
						style={{
							left: `${(k % 2 ? 70 : 6) + hash(k * 7 + 1) * 24}%`,
							top: `${8 + hash(k * 13 + 5) * 84}%`,
						}}
					/>
				)}
			</For>
		</div>
	);
}

/** The front page: what cryosleep is, and a capsule that thaws into a real machine. */
export function Landing() {
	let [state, setState] = createSignal<
		"frozen" | "thawing" | "running" | "moved" | "error"
	>("frozen");
	let [stage, setStage] = createSignal("frozen");
	let [live, setLive] = createSignal<
		{ local: Local; booted: Booted } | undefined
	>();
	let [drawer, setDrawer] = createSignal(false);
	let release = () => {};
	let capsule!: HTMLDivElement;
	let [moved, setMoved] = createSignal<string | undefined>();
	let [error, setError] = createSignal("");
	let moving = new URLSearchParams(location.search).get("try") === "move";

	onSettled(() => {
		if (moving) void thaw();
	});

	let thaw = async () => {
		setState("thawing");
		try {
			let machine = await import("../lib/machine");
			let booted = await machine.boot((s) => setStage(s));
			analytics.track("thaw", {
				from: moving ? "demo:shuttle" : "landing",
				network: !!booted.activity,
			});
			setStage("crew awake");
			setLive({ local: await machine.attach(booted.vm), booted });
			release = leave.hold();
			if (matchMedia("(max-width: 900px)").matches)
				capsule.scrollIntoView({ block: "start" });
			setState("running");
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
			setState("error");
		}
	};

	return (
		<main class="shell">
			<section class="hero">
				<div class="pitch">
					<span class="label reveal">
						Linux kernel · WebAssembly · no install
					</span>
					<h1 class="reveal">
						A real VM <em>in a tab.</em>
					</h1>
					<ul class="beats reveal">
						<For each={BEATS}>
							{(b) => (
								<li>
									<img src={`/brand/${b.icon}.svg`} alt="" class={b.icon} />
									<b>{b.verb}</b>
									<span>{b.rest}</span>
								</li>
							)}
						</For>
					</ul>
					<div class="cta" data-gone={state() === "frozen" ? undefined : ""}>
						<Button class="button primary" onClick={thaw}>
							Try it now
						</Button>
						<Show when={!auth.user()}>
							<p class="hint net-hint">
								<button
									class="link"
									type="button"
									onClick={() => auth.signIn()}
								>
									Sign in
								</button>{" "}
								first to give it a network.
							</p>
						</Show>
					</div>
				</div>
				<div class="capsule panel reveal" data-state={state()} ref={capsule}>
					<Switch>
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
												origin="own"
												onClose={() => setDrawer(false)}
											/>
										</Show>
									}
									actions={
										<Actions
											local={l().local}
											move={moving}
											onMoved={(link) => {
												release();
												setMoved(link);
												setState("moved");
											}}
										/>
									}
								/>
							)}
						</Match>
					</Switch>
					<div class="frost">
						<Show when={state() === "frozen"}>
							<Glints />
						</Show>
						<div class="pod-card">
							<Show
								when={moved()}
								fallback={
									<img class="pod" src={`/brand/${POD[state()]}.svg`} alt="" />
								}
							>
								{(link) => (
									<Qr text={link()} label="The moved machine's link" />
								)}
							</Show>
							<span class="label">
								{moved()
									? "scan it to thaw on your phone"
									: "pod 01 · alpine 3.24 · 512 MiB"}
							</span>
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
			<p class="section-lead">
				This site runs on six packages, each with one job. Open a card to try
				one.
			</p>
			<section class="manifest">
				<For each={CREW}>
					{(c) => (
						<a class="crew-card" href={c.href}>
							<span class="label">@cryosleep/{c.name}</span>
							<h3>{c.name}</h3>
							<p>{c.text}</p>
							<span class="try">
								{c.try}
								<span aria-hidden="true"> →</span>
							</span>
						</a>
					)}
				</For>
			</section>
			<footer>
				<span>cryosleep.dev</span>
				<span>
					made by <a href="https://lukeed.com">lukeed</a>
				</span>
			</footer>
		</main>
	);
}
