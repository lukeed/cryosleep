---
title: wisp
summary: TCP and UDP for code that has only a WebSocket. A Wisp v2 client and server, with v1 fallback, for browsers, Bun, Node, and Cloudflare Workers.
group: Packages
order: 7
---

```sh
npm install @cryosleep/wisp
```

A browser can't open a TCP socket. [Wisp](https://github.com/MercuryWorkshop/wisp-protocol) carries many TCP and UDP streams over one WebSocket: the client asks the server to connect somewhere, and the server pipes the bytes. A cryosleep machine in a browser gets its network this way.

The package speaks Wisp v2 and falls back to v1 in both directions, so it works with other Wisp clients and servers, unkernel's too.

- One server core, with adapters for `Bun.serve`, Node (with [`ws`](https://github.com/websockets/ws)), and Workers (with `cloudflare:sockets`).
- Wisp v2: UDP, password and Ed25519 sign-in, a message of the day, and open confirmations.
- Flow control on every TCP stream.
- The server refuses loopback, private, and link-local addresses by default, also after DNS on Node and Bun.

## Client

```ts
import * as wisp from "@cryosleep/wisp";

let client = await wisp.connect("wss://example.com/wisp/");
let stream = client.tcp("example.com", 80);

let writer = stream.writable.getWriter();
await writer.write(
  new TextEncoder().encode(
    "GET / HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n",
  ),
);
await stream.readable.pipeTo(toYourOutput);
```

Streams are web streams. Writes wait for the server's buffer, so a client can't flood it.

> Wisp has no half-close. Closing `writable` sends nothing: call `stream.close()` to end the stream.

## Server

### Bun

```ts
import * as bun from "@cryosleep/wisp/bun";

let wisp = bun.create({ motd: "hello" });

Bun.serve({
  port: 8080,
  fetch(req, server) {
    if (wisp.upgrade(req, server)) return;
    return new Response("not found", { status: 404 });
  },
  websocket: wisp.websocket,
});
```

### Node

```ts
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import * as node from "@cryosleep/wisp/node";

let wisp = node.create();
let server = createServer();
new WebSocketServer({ server, handleProtocols: node.protocol }).on(
  "connection",
  (ws, req) => wisp.accept(ws, req),
);
server.listen(8080);
```

### Cloudflare Workers

```ts
import * as workers from "@cryosleep/wisp/workers";

export default {
  fetch: (req) => workers.handle(req, { motd: "hello from the edge" }),
};
```

Workers can't send UDP, so this server doesn't offer it.

## Server options

Every adapter takes the same options:

| Option    |                                                                 | Default              |
| --------- | --------------------------------------------------------------- | -------------------- |
| `allow`   | Decides each destination: `true`, `false`, or a close reason.   | all public addresses |
| `auth`    | Asks for a password or an Ed25519 key (Wisp v2).                | none                 |
| `meter`   | Counts bytes per stream; return `false` to close it.            |                      |
| `motd`    | A message of the day.                                           |                      |
| `buffer`  | Packets buffered per stream.                                    | `128`                |
| `streams` | Open streams per client.                                        | `128`                |
| `timeout` | How long a connection may take to open, in ms.                  | `10000`              |
| `udp`     | Offer UDP.                                                      | `true`               |
| `local`   | Allow loopback and private addresses. For trusted clients only. | `false`              |

`@cryosleep/wisp/server` is the core under the adapters: it takes any WebSocket and any way to open sockets.
