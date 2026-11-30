import { Button } from "@ui-sdk/solid/button";
import { Show } from "solid-js";

import * as auth from "../lib/auth";

/** The site header: the mark, the docs, and sign-in state. */
export function Topbar() {
	return (
		<header class="shell topbar">
			<a class="mark" href="/">
				<img src="/brand/lockup.svg" alt="cryosleep" />
			</a>
			<nav class="top-right" aria-label="Site">
				<a class="button ghost" href="/docs/">
					Docs
				</a>
				<Show
					when={auth.user()}
					fallback={
						<Button class="button ghost" onClick={() => auth.signIn()}>
							Sign in<span class="wide"> with GitHub</span>
						</Button>
					}
				>
					{(u) => (
						<span class="status">
							<span class="led" data-state="running" />
							<strong>{u().login}</strong>
							<Button class="button ghost" onClick={() => auth.signOut()}>
								Sign out
							</Button>
						</span>
					)}
				</Show>
			</nav>
		</header>
	);
}
