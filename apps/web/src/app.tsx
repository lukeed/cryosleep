import { OverlayHost } from "@ui-sdk/solid/overlays";
import {
	Toast,
	ToastClose,
	ToastDescription,
	ToastRegion,
	ToastTitle,
} from "@ui-sdk/solid/toast";
import { lazy, Loading, Match, Switch } from "solid-js";

import { Topbar } from "./components/topbar";
import { Landing } from "./pages/landing";

const Open = lazy(() => import("./pages/open"), { export: "Open" });
const Room = lazy(() => import("./pages/room"), { export: "Room" });
const Crew = lazy(() => import("./pages/crew"), { export: "Crew" });

/**
 * Routes by path: /b/<id> opens a shared machine, /d/<name> a demo, /d/crew
 * seats two people at one machine, /r joins a room, anything else is the front
 * page.
 */
export function App() {
	let path = location.pathname;
	return (
		<>
			<Topbar />
			<Loading fallback={<main class="shell center" />}>
				<Switch fallback={<Landing />}>
					<Match when={path === "/d/crew"}>
						<Crew />
					</Match>
					<Match when={path.startsWith("/b/") || path.startsWith("/d/")}>
						<Open />
					</Match>
					<Match when={path === "/r"}>
						<Room />
					</Match>
				</Switch>
			</Loading>
			<ToastRegion class="toasts" aria-label="Notifications">
				{() => (
					<Toast class="toast panel">
						<ToastTitle class="sheet-title" />
						<ToastDescription class="sheet-body" />
						<ToastClose class="button ghost" aria-label="Dismiss" />
					</Toast>
				)}
			</ToastRegion>
			<OverlayHost />
		</>
	);
}
