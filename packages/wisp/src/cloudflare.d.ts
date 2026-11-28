declare module "cloudflare:sockets" {
	export function connect(
		address: { hostname: string; port: number },
		options?: {
			secureTransport?: "off" | "on" | "starttls";
			allowHalfOpen?: boolean;
		},
	): {
		readable: ReadableStream<Uint8Array>;
		writable: WritableStream<Uint8Array>;
		opened: Promise<unknown>;
		closed: Promise<void>;
		close(): Promise<void>;
	};
}

declare var WebSocketPair: {
	new (): { 0: WebSocket; 1: WebSocket & { accept(): void } };
};
