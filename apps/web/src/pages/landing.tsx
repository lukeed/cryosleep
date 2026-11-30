import { Button } from "@ui-sdk/solid/button";
import { toast } from "@ui-sdk/solid/toast";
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

import { Unsupported } from "../components/unsupported";
import * as analytics from "../lib/analytics";
import * as auth from "../lib/auth";
import * as leave from "../lib/leave";
import * as support from "../lib/support";
import { Qr } from "../components/qr";

const Running = lazy(() => import("../components/running"), {
	export: "Running",
});

import type { Kept } from "@cryosleep/blackbox";
import type { Live } from "../lib/machine";

/**
 * A package of the ecosystem: what it does, how to get it, and its demo, when
 * it has one.
 */
type Package = {
	name: string;
	install: string;
	text: string;
	demo?: { href: string; label: string };
};

const PACKAGES: Package[] = [
	{
		name: "pod",
		install: "npm i @cryosleep/pod",
		text: "A running machine as one encrypted file: memory, processes and terminals.",
		demo: { href: "/d/pod", label: "Restore a frozen machine" },
	},
	{
		name: "blackbox",
		install: "npm i @cryosleep/blackbox",
		text: "Send a bug as a link, not as steps. Whoever opens it gets the machine exactly as you left it.",
		demo: { href: "/d/blackbox", label: "Open a bug someone sent" },
	},
	{
		name: "shuttle",
		install: "npm i @cryosleep/shuttle",
		text: "Start on your laptop, continue on your phone. The machine moves, mid-command.",
		demo: { href: "/d/shuttle", label: "Move a running machine" },
	},
	{
		name: "bridge",
		install: "npm i @cryosleep/bridge",
		text: "One machine, many people at the keyboard. Peer to peer, with the host role passed hand to hand.",
		demo: { href: "/d/crew", label: "Hand a machine over" },
	},
	{
		name: "intercom",
		install: "npm i @cryosleep/intercom",
		text: "Terminals shared live: who is on which one, who is typing, and scrollback for late joiners.",
		demo: { href: "/d/crew", label: "Watch two seats type" },
	},
	{
		name: "preflight",
		install: "npm i @cryosleep/preflight",
		text: "Every pull request gets a machine with the branch already built. Reviewers run it instead of reading it.",
		demo: {
			href: "/d/preflight",
			label: "Open a PR's machine",
		},
	},
	{
		name: "wisp",
		install: "npm i @cryosleep/wisp",
		text: "TCP and UDP for machines in a browser, over one WebSocket. A client and a server for Workers, Node and Bun.",
	},
	{
		name: "cli",
		install: "npx cryosleep run",
		text: "Boot a machine in your own terminal, freeze it into a link, or thaw one someone sent.",
	},
];

const BEATS = [
	{ icon: "frozen", verb: "Freeze", rest: "it mid-command." },
	{ icon: "transit", verb: "Export", rest: "it as a link." },
	{ icon: "running", verb: "Resume", rest: "it on another device." },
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

/**
 * Points of frost that glint in three stepped frames, never together. Still
 * under reduced motion, paused off screen.
 */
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

/**
 * The front page: what cryosleep is, and a capsule that thaws into a real
 * machine.
 */
export function Landing() {
	let [state, setState] = createSignal<
		"frozen" | "thawing" | "running" | "moved" | "error"
	>("frozen");
	let [stage, setStage] = createSignal("frozen");
	let [live, setLive] = createSignal<Live | undefined>();
	let release = () => {};
	let capsule!: HTMLDivElement;
	let [moved, setMoved] = createSignal<Kept | undefined>();
	let [resuming, setResuming] = createSignal(false);
	let [code, setCode] = createSignal(false);
	let copy = async (link: string) => {
		await navigator.clipboard.writeText(link);
		toast("Link copied");
	};
	let [error, setError] = createSignal("");
	let runs = support.machines();
	let thaw = async () => {
		setState("thawing");
		try {
			let machine = await import("../lib/machine");
			let booted = await machine.boot((s) => setStage(s));
			analytics.track("thaw", {
				from: "landing",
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

	/**
	 * Resumes the moved machine in this tab, from the pod kept when it left: a
	 * second copy, since the link still opens.
	 */
	let resume = async () => {
		let kept = moved();
		if (!kept) return;
		setResuming(true);
		try {
			let machine = await import("../lib/machine");
			let next = await machine.reopen(kept, { network: !!auth.user() });
			setMoved(undefined);
			setCode(false);
			setLive(next);
			release = leave.hold();
			setState("running");
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
			setState("error");
		} finally {
			setResuming(false);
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
						<Button class="button primary" disabled={!runs} onClick={thaw}>
							Try it now
						</Button>
						<Show when={!runs}>
							<Unsupported />
						</Show>
						<Show when={runs && !auth.user()}>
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
								<Running
									live={l()}
									origin="own"
									onMoved={(kept) => {
										release();
										setLive(undefined);
										setMoved(kept);
										setState("moved");
									}}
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
								when={code() && moved()}
								fallback={
									<img class="pod" src={`/brand/${POD[state()]}.svg`} alt="" />
								}
							>
								{(kept) => (
									<Qr text={kept().url} label="Code to scan with a phone" />
								)}
							</Show>
							<Show when={!moved()}>
								<span class="label">pod 01 · alpine 3.24 · 512 MiB</span>
							</Show>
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
								<strong>{state() === "moved" ? "moved" : stage()}</strong>
							</span>
							<Switch>
								<Match when={state() === "moved" && moved()}>
									{(kept) => (
										<>
											<a class="button primary" href={kept().url}>
												Open link
											</a>
											<div class="cap-more">
												<button
													class="text-button"
													type="button"
													onClick={() => setCode(!code())}
												>
													{code() ? "Hide code" : "Show code"}
												</button>
												<span aria-hidden="true">·</span>
												<button
													class="text-button"
													type="button"
													onClick={() => void copy(kept().url)}
												>
													Copy link
												</button>
												<span aria-hidden="true">·</span>
												<button
													class="text-button"
													type="button"
													disabled={resuming()}
													onClick={resume}
												>
													{resuming() ? "Starting" : "Run a copy here"}
												</button>
											</div>
										</>
									)}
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
			<div class="section-head" id="ecosystem">
				<h2>Ecosystem</h2>
				<span class="label">{PACKAGES.length} packages</span>
			</div>
			<div class="section-lead">
				<p>
					cryosleep is a set of packages you can compose with for use in
					browsers, Node, Bun, or any CI system. This site and its examples are
					made using these packages.
				</p>
				<p>
					Each card below explains a package, and most include their own demo.
				</p>
			</div>
			<section class="ecosystem">
				<For each={PACKAGES}>
					{(p) => (
						<article class="package">
							<code class="install">{p.install}</code>
							<h3>
								<a href={`/docs/${p.name}/`}>{p.name}</a>
							</h3>
							<p>{p.text}</p>
							<Show when={p.demo}>
								{(d) => (
									<a class="demo-link" href={d().href}>
										<span class="badge">demo</span>
										<span>
											{d().label}
											<span aria-hidden="true">{"\u00a0→"}</span>
										</span>
									</a>
								)}
							</Show>
						</article>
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
