import { Match, Switch } from "solid-js";

import { Topbar } from "./components/topbar";
import { Landing } from "./pages/landing";
import { Open } from "./pages/open";
import { Room } from "./pages/room";

/** Routes by path: /b/<id> opens a shared machine, /r joins a room, anything else is the front page. */
export function App() {
	let path = location.pathname;
	return (
		<>
			<Topbar />
			<Switch fallback={<Landing />}>
				<Match when={path.startsWith("/b/")}>
					<Open />
				</Match>
				<Match when={path === "/r"}>
					<Room />
				</Match>
			</Switch>
		</>
	);
}
