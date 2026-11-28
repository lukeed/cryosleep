# @cryosleep/wisp

> A [Wisp](https://github.com/MercuryWorkshop/wisp-protocol) client _and_ server for browsers, Bun, Node.js, and Cloudflare Workers.

Browsers can't open raw TCP or UDP sockets. Wisp fixes that with one WebSocket that carries many streams: the browser asks the server to connect somewhere, and the server pipes bytes back & forth.

This package speaks Wisp v2 and falls back to v1, so it works with existing clients &mdash; including [unkernel](https://github.com/pithings/unkernel)'s, which is how a Linux machine in a browser tab gets online.

- Client & server in one package, with strict types
- Wisp v2: UDP, password & Ed25519 sign-in, a message of the day, and open confirmations
- Wisp v1 fallback, in both directions
- Flow control on every TCP stream
- One server core, with adapters for `Bun.serve`, Node.js (via [`ws`](https://github.com/websockets/ws)), and Workers (via `cloudflare:sockets`)
- Refuses loopback, private & link-local destinations by default &mdash; even after DNS, on Node and Bun

## Install

```
$ npm install --save @cryosleep/wisp
```

## Usage

### Client

Works anywhere there's a `WebSocket`, which is everywhere now :tada:

```js
import * as wisp from "@cryosleep/wisp";

let client = await wisp.connect("wss://example.com/wisp/");

let stream = client.tcp("example.com", 80);
let writer = stream.writable.getWriter();
await writer.write(
  new TextEncoder().encode(
    "GET / HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n",
  ),
);

await stream.readable.pipeTo(
  new WritableStream({
    write: (chunk) => console.log(new TextDecoder().decode(chunk)),
  }),
);
```

Streams are plain [web streams](https://developer.mozilla.org/en-US/docs/Web/API/Streams_API), so `pipeTo` and friends all work. Writes wait for the server's buffer, so you can't flood it.

> **Note:** Wisp has no half-close. Closing `writable` sends nothing; call `stream.close()` to end the stream.

### Server: Bun

```js
import * as bun from "@cryosleep/wisp/bun";

let wisp = bun.create({ motd: "hello!" });

Bun.serve({
  port: 8080,
  fetch(req, server) {
    if (wisp.upgrade(req, server)) return;
    return new Response("not found", { status: 404 });
  },
  websocket: wisp.websocket,
});
```

### Server: Node.js

```js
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

### Server: Cloudflare Workers

```js
import * as workers from "@cryosleep/wisp/workers";

export default {
  fetch: (req) => workers.handle(req, { motd: "hello from the edge" }),
};
```

Workers can't send UDP, so the server doesn't offer it there.

## Options

Every server adapter takes the same options:

```js
bun.create({
  // decide each destination: true, false, or a close reason
  allow: (target, meta) => target.port === 443,

  // ask for credentials (Wisp v2 only)
  auth: {
    password: (user, password, request) =>
      user === "ripley" && password === "nostromo",
  },

  // count bytes; return false to close the stream
  meter: (bytes, direction, meta) => true,

  motd: "be nice",
  buffer: 128, // packets buffered per stream
  streams: 128, // open streams per client
  timeout: 10e3, // ms to open a connection
  udp: true,
  local: false, // allow loopback & private addresses (trusted clients only!)
});
```

Running something exotic? The core in `@cryosleep/wisp/server` takes any WebSocket and any way to open sockets. The adapters are tiny wrappers around it.

## License

MIT
