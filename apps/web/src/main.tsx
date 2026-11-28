import "./styles.css";

import { render } from "@solidjs/web";

import { App } from "./app";
import "./lib/agent";
import * as auth from "./lib/auth";

auth.restoreHash();
void auth.refresh();
render(() => <App />, document.getElementById("app")!);
