import { describe, expect, setDefaultTimeout, test } from "bun:test";

import * as peer from "./peer";

setDefaultTimeout(10_000);

/** A data channel pair that opens when the test says, and delivers at once. */
class FakeChannel extends EventTarget {
	readyState: RTCDataChannelState = "connecting";
	binaryType = "arraybuffer";
	bufferedAmount = 0;
	bufferedAmountLowThreshold = 0;
	other: FakeChannel | undefined;
	send(data: Uint8Array): void {
		let copy = data.slice();
		queueMicrotask(() =>
			this.other?.dispatchEvent(
				Object.assign(new Event("message"), { data: copy.buffer }),
			),
		);
	}
	open(): void {
		this.readyState = "open";
		this.dispatchEvent(new Event("open"));
	}
	close(): void {}
}

/** Two fake peer connections whose lanes pair up by id. */
function pair() {
	let lanes: Record<string, Map<number, FakeChannel>> = {
		a: new Map(),
		b: new Map(),
	};
	let make = (side: "a" | "b") =>
		class extends EventTarget {
			localDescription = null;
			signalingState = "stable";
			createDataChannel(_: string, init: { id: number }): FakeChannel {
				let dc = new FakeChannel();
				lanes[side]!.set(init.id, dc);
				let mate = lanes[side === "a" ? "b" : "a"]!.get(init.id);
				if (mate) {
					dc.other = mate;
					mate.other = dc;
				}
				return dc;
			}
			async setLocalDescription(): Promise<void> {}
			async setRemoteDescription(): Promise<void> {}
			async addIceCandidate(): Promise<void> {}
			close(): void {}
		} as unknown as typeof RTCPeerConnection;
	let open = () => {
		for (let side of ["a", "b"] as const)
			for (let dc of lanes[side]!.values()) dc.open();
	};
	return { A: make("a"), B: make("b"), open };
}

describe("peer", () => {
	test("uses the relay at once, then the direct link, and keeps every message in order", async () => {
		let fake = pair();
		let ends: Record<string, peer.Peer> = {};
		let wire = (you: string, them: string): peer.Wire => ({
			you,
			signal() {},
			relay(_, lane, data) {
				let copy = data.slice();
				setTimeout(() => ends[them]!.relay(lane, copy), 30);
			},
			drain: async () => {},
		});
		ends.b = peer.connect(wire("bbbbbbbb", "aaaaaaaa"), "aaaaaaaa", {
			ice: [],
			RTCPeerConnection: fake.B,
		});
		ends.a = peer.connect(wire("aaaaaaaa", "bbbbbbbb"), "bbbbbbbb", {
			ice: [],
			RTCPeerConnection: fake.A,
		});
		ends.aaaaaaaa = ends.a;
		ends.bbbbbbbb = ends.b;

		let started = Date.now();
		let a = await ends.a.channel("intercom");
		let b = await ends.b.channel("intercom");
		expect(Date.now() - started).toBeLessThan(100);

		let got: number[] = [];
		b.receive((m) => got.push(m[0]!));
		for (let n = 1; n <= 3; n++) a.send(new Uint8Array([n]));
		fake.open();
		await new Promise((r) => setTimeout(r, 0));
		for (let n = 4; n <= 6; n++) a.send(new Uint8Array([n]));
		await new Promise((r) => setTimeout(r, 120));
		expect(got).toEqual([1, 2, 3, 4, 5, 6]);
	});
});
