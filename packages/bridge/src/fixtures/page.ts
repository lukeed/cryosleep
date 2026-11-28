import * as intercom from "@cryosleep/intercom";
import * as shuttle from "@cryosleep/shuttle";
import { createKernel } from "unkernel";

import * as bridge from "../index";

import type { Client } from "@cryosleep/intercom";

type State = {
	room?: bridge.Room;
	hosting?: bridge.Hosting;
	client?: Client;
	texts: Record<string, string>;
	terms: Record<string, intercom.Term>;
};

let state: State = { texts: {}, terms: {} };
let kernel = new URL("/unkernel.wasm", location.href).href;

function local(hosting: bridge.Hosting): void {
	let [a, b] = intercom.pair();
	hosting.host.join(a);
	void intercom.client(b, { name: "me" }).then((c) => {
		state.client = c;
	});
}

function wire(room: bridge.Room): void {
	bridge.follow(room, {
		resume: (p) => shuttle.resume(p, { kernel }),
		hosting(h) {
			state.hosting = h;
			local(h);
		},
	});
	bridge.view(room, {
		name: "viewer",
		client(c) {
			state.client = c;
		},
	});
}

let api = {
	async host(base: string, relay: "auto" | "always") {
		let room = await bridge.create({
			api: base,
			web: location.origin,
			turnstile: "ok",
			name: "alice",
			relay,
		});
		state.room = room;
		let vm = await createKernel({ kernel, memoryMiB: 256 });
		await vm.exec("true");
		state.hosting = bridge.serve(room, vm);
		local(state.hosting);
		wire(room);
		return room.link;
	},
	async guest(base: string, link: string, relay: "auto" | "always") {
		let room = await bridge.join(bridge.parse(link)!, {
			api: base,
			web: location.origin,
			name: "bob",
			relay,
		});
		state.room = room;
		wire(room);
		return room.you;
	},
	ready: () =>
		state.client !== undefined && (state.room?.host() ?? null) !== null,
	hosting: () => state.hosting !== undefined,
	async open(session?: string) {
		state.client = state.client!;
		let term = await state.client.open({ cols: 80, rows: 24, session });
		state.terms[term.id] = term;
		state.texts[term.id] = "";
		let reader = term.output.getReader();
		void (async () => {
			for (let r = await reader.read(); !r.done; r = await reader.read())
				state.texts[term.id] += new TextDecoder().decode(r.value);
		})();
		return term.id;
	},
	type: (id: string, text: string) => state.terms[id]!.write(text),
	text: (id: string) => state.texts[id] ?? "",
	async handoff() {
		let room = state.room!;
		let to = room.peers()[0]!.id;
		let hosting = state.hosting!;
		state.hosting = undefined;
		state.client = undefined;
		await bridge.handoff(room, hosting, to);
	},
};

Object.assign(globalThis, { cryo: api });
