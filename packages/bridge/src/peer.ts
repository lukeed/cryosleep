import type { Channel } from "@cryosleep/intercom";
/**
 * How a peer reaches the other: signals and relayed frames, which the room
 * signs and encrypts.
 */
export type Wire = {
	you: string;
	signal(to: string, data: unknown): void;
	relay(to: string, lane: number, data: Uint8Array): void;
	/**
	 * Resolves once the relayed frames sent so far to `to` on `lane` have mostly
	 * left.
	 */
	drain(to: string, lane: number): Promise<void>;
};

export const LANES = { intercom: 0, shuttle: 1, receipt: 2 } as const;
export type Lane = keyof typeof LANES;

const HIGH_WATER = 8 * 1024 * 1024;
const LOW_WATER = 1024 * 1024;

type Inbox = {
	push(message: Uint8Array): void;
	listen(fn: (message: Uint8Array) => void): void;
};

function inbox(): Inbox {
	let queue: Uint8Array[] = [];
	let listener: ((m: Uint8Array) => void) | undefined;
	return {
		push(m) {
			if (listener) listener(m);
			else queue.push(m);
		},
		listen(fn) {
			listener = fn;
			for (let m of queue.splice(0)) fn(m);
		},
	};
}

/**
 * A Channel over an RTCDataChannel, with flow control so large sends never
 * overflow the browser's buffer.
 *
 * @example
 * 	let ch = peer.wrap(dc);
 */
export function wrap(dc: RTCDataChannel): Channel {
	dc.binaryType = "arraybuffer";
	dc.bufferedAmountLowThreshold = LOW_WATER;
	let box = inbox();
	let pending: Uint8Array<ArrayBuffer>[] = [];
	let waiters: (() => void)[] = [];
	let { promise: closed, resolve } = Promise.withResolvers<void>();
	let roomy = () =>
		dc.readyState !== "open" ||
		(!pending.length && dc.bufferedAmount < HIGH_WATER);
	let flush = () => {
		while (
			pending.length &&
			dc.readyState === "open" &&
			dc.bufferedAmount < HIGH_WATER
		)
			dc.send(pending.shift()!);
		if (roomy()) for (let w of waiters.splice(0)) w();
	};
	dc.addEventListener("bufferedamountlow", flush);
	dc.addEventListener("message", (e) =>
		box.push(new Uint8Array(e.data as ArrayBuffer)),
	);
	dc.addEventListener("close", () => {
		resolve();
		for (let w of waiters.splice(0)) w();
	});
	return {
		send(message) {
			pending.push(message.slice());
			flush();
		},
		receive: (fn) => box.listen(fn),
		close: () => dc.close(),
		closed,
		drain: () =>
			roomy()
				? Promise.resolve()
				: new Promise<void>((r) => void waiters.push(r)),
	};
}

export type Options = {
	ice: RTCIceServer[];
	/**
	 * "always" skips WebRTC; "never" waits for a direct connection and never
	 * relays. @default "auto"
	 */
	relay?: "auto" | "always" | "never";
	/**
	 * The DTLS certificate to use. Without one, the browser makes one in the
	 * background, and an offer made before it is ready can fail ("Fingerprint
	 * provided but no identity available").
	 */
	certificate?: RTCCertificate;
	RTCPeerConnection?: typeof RTCPeerConnection;
};

/**
 * A DTLS certificate for every peer connection of a room, made once before the
 * first one.
 *
 * @example
 * 	let cert = await peer.certificate();
 */
export async function certificate(
	Ctor: typeof RTCPeerConnection | undefined = globalThis.RTCPeerConnection,
): Promise<RTCCertificate | undefined> {
	if (typeof Ctor?.generateCertificate !== "function") return;
	return Ctor.generateCertificate({
		name: "ECDSA",
		namedCurve: "P-256",
	} as EcKeyGenParams);
}

export type Peer = {
	id: string;
	/**
	 * The lane's channel. It receives from both the direct connection and the
	 * relay, and sends directly once it can. It lives as long as the peer, so its
	 * close() does nothing.
	 */
	channel(lane: Lane): Promise<Channel>;
	signal(data: unknown): Promise<void>;
	/** Delivers bytes that arrived through the room relay. */
	relay(lane: number, data: Uint8Array): void;
	close(): void;
};

type Merged = {
	channel: Channel;
	direct: Promise<Channel | undefined>;
	/** Delivers a message that came through the relay, in order. */
	relayed(message: Uint8Array): void;
};

/**
 * A connection to one other peer: WebRTC with perfect negotiation, and the room
 * relay alongside.
 *
 * @example
 * 	let p = peer.connect(wire, "abc12345", { ice });
 */
export function connect(wire: Wire, id: string, options: Options): Peer {
	let { relay = "auto" } = options;
	let polite = wire.you > id;
	let lanes = new Map<number, Merged>();
	let pc: RTCPeerConnection | undefined;
	let makingOffer = false;
	let ignoreOffer = false;
	let { promise: closed, resolve: close } = Promise.withResolvers<void>();
	/** Drops a direct link that failed to negotiate; lanes stay on the relay. */
	let unlink = () => {
		pc?.close();
		pc = undefined;
	};

	if (relay !== "always") {
		let Ctor = options.RTCPeerConnection ?? RTCPeerConnection;
		pc = new Ctor({
			iceServers: options.ice,
			...(options.certificate ? { certificates: [options.certificate] } : {}),
		});
		let conn = pc;
		conn.addEventListener("negotiationneeded", async () => {
			try {
				makingOffer = true;
				await conn.setLocalDescription();
				wire.signal(id, { description: conn.localDescription });
			} catch {
				unlink();
			} finally {
				makingOffer = false;
			}
		});
		conn.addEventListener("icecandidate", (e) => {
			if (e.candidate) wire.signal(id, { candidate: e.candidate });
		});
	}

	for (let lane of Object.values(LANES)) {
		let box = inbox();
		let dc = pc?.createDataChannel(`lane-${lane}`, {
			negotiated: true,
			id: lane,
			ordered: true,
		});
		let opened: Channel | undefined;
		let waiting: Uint8Array[] = [];
		let relayed = 0;
		let heard = 0;
		/**
		 * How many relayed messages the peer sent before its direct link opened,
		 * once its fence arrives.
		 */
		let fence: number | undefined;
		let held: Uint8Array[] = [];
		let release = () => {
			if (fence === undefined || heard < fence) return;
			for (let m of held.splice(0)) box.push(m);
		};
		let direct = new Promise<Channel | undefined>((resolve) => {
			if (!dc) return resolve(undefined);
			let ready = () => {
				let link = wrap(dc);
				link.receive((m) => {
					if (fence === undefined) {
						fence = new DataView(m.buffer, m.byteOffset).getUint32(0, true);
						return release();
					}
					if (heard >= fence && !held.length) box.push(m);
					else held.push(m.slice());
				});
				let count = new Uint8Array(4);
				new DataView(count.buffer).setUint32(0, relayed, true);
				link.send(count);
				opened = link;
				for (let m of waiting.splice(0)) link.send(m);
				resolve(link);
			};
			if (dc.readyState === "open") ready();
			else dc.addEventListener("open", ready, { once: true });
			dc.addEventListener("error", () => resolve(undefined), { once: true });
			dc.addEventListener("close", () => resolve(undefined), { once: true });
		});
		let channel: Channel = {
			send(message) {
				if (opened) return opened.send(message);
				if (relay === "never") return void waiting.push(message.slice());
				relayed++;
				wire.relay(id, lane, message);
			},
			receive: (fn) => box.listen(fn),
			close() {},
			closed,
			async drain() {
				if (opened) return opened.drain?.();
				if (relay === "never") return (await direct)?.drain?.();
				return wire.drain(id, lane);
			},
		};
		lanes.set(lane, {
			channel,
			direct,
			relayed(m) {
				heard++;
				box.push(m);
				release();
			},
		});
	}

	return {
		id,
		async channel(name) {
			let merged = lanes.get(LANES[name])!;
			if (relay === "never") await merged.direct;
			return merged.channel;
		},
		async signal(data) {
			if (!pc || typeof data !== "object" || data === null) return;
			let conn = pc;
			if ("description" in data && data.description) {
				let description = data.description as RTCSessionDescriptionInit;
				let collision =
					description.type === "offer" &&
					(makingOffer || conn.signalingState !== "stable");
				ignoreOffer = !polite && collision;
				if (ignoreOffer) return;
				try {
					await conn.setRemoteDescription(description);
					if (description.type === "offer") {
						await conn.setLocalDescription();
						wire.signal(id, { description: conn.localDescription });
					}
				} catch {
					unlink();
				}
			} else if ("candidate" in data && data.candidate) {
				try {
					await conn.addIceCandidate(data.candidate as RTCIceCandidateInit);
				} catch (err) {
					if (!ignoreOffer) throw err;
				}
			}
		},
		relay(lane, data) {
			lanes.get(lane)?.relayed(data.slice());
		},
		close() {
			unlink();
			close();
		},
	};
}
