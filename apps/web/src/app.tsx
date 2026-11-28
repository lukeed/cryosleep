import { lazy, Loading, Match, Switch } from "solid-js";

import { Topbar } from "./components/topbar";
import { Landing } from "./pages/landing";

const Open = lazy(() => import("./pages/open"), { export: "Open" });
const Room = lazy(() => import("./pages/room"), { export: "Room" });

/** Routes by path: /b/<id> opens a shared machine, /r joins a room, anything else is the front page. */
export function App() {
	let path = location.pathname;
	return (
		<>
			<Topbar />
			<Loading fallback={<main class="shell center" />}>
				<Switch fallback={<Landing />}>
					<Match when={path.startsWith("/b/")}>
						<Open />
					</Match>
					<Match when={path === "/r"}>
						<Room />
					</Match>
				</Switch>
			</Loading>
		</>
	);
}
