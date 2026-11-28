import { Show } from "solid-js";

import * as auth from "../lib/auth";

/** The site header: the mark, and sign-in state. */
export function Topbar() {
	return (
		<header class="shell topbar">
			<a class="mark" href="/">
				<img src="/pod.svg" alt="" />
				cryosleep
			</a>
			<Show
				when={auth.user()}
				fallback={
					<button class="button ghost" onClick={() => auth.signIn()}>
						Sign in<span class="wide"> with GitHub</span>
					</button>
				}
			>
				{(u) => (
					<span class="status">
						<span class="led" data-state="running" />
						<strong>{u().login}</strong>
						<button class="button ghost" onClick={() => void auth.signOut()}>
							Sign out
						</button>
					</span>
				)}
			</Show>
		</header>
	);
}
