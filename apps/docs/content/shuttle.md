---
title: shuttle
summary: Move a running machine. It stops in one place and carries on in another, mid-command, through a link or over a direct channel.
group: Packages
order: 3
---

```sh
npm install @cryosleep/shuttle
```

shuttle freezes a machine, carries it, and resumes it. Start a build on your laptop and watch it finish on your phone: the processes don't restart, they continue.

<a class="demo-link" href="/d/shuttle"><span class="badge">demo</span><span>A counting machine. Move it to your phone, and it keeps counting there.&nbsp;→</span></a>

## Through a link

```ts
import * as shuttle from "@cryosleep/shuttle";

let { url } = await shuttle.send(vm, { token });
// on the other device:
let { vm: again, pod } = await shuttle.receive(url);
```

`send` freezes the machine and uploads it with [blackbox](/docs/blackbox/). The machine stops where it was: only one copy runs.

## Over a channel

Between two peers that already talk (a WebRTC data channel, a WebSocket), send the pod directly:

```ts
await shuttle.transmit(frozen, channel, { key: sharedSecret });
// on the other side:
let frozen = await shuttle.accept(channel, { key: sharedSecret });
```

Pass a `key` that both sides know. Without one, a fresh key travels with the pod: that is safe only on a channel that is direct and encrypted.

## Get the terminals back

A resumed machine keeps its terminal sessions. Attach to them, for example with [intercom](/docs/intercom/):

```ts
let vm = await shuttle.resume(frozen);
let host = intercom.host(vm);
await host.adopt(frozen.manifest.sessions);
```

## API

### shuttle.suspend(vm, options?)

Freezes a machine into a [pod](/docs/pod/). It retries the snapshot while terminal data is in flight.

| Option     | Type              |                                                                                       |
| ---------- | ----------------- | ------------------------------------------------------------------------------------- |
| `distro`   | `Manifest.Distro` | The distro the machine booted, so the pod can find it again.                          |
| `title`    | `string`          | A name for people.                                                                    |
| `keep`     | `boolean`         | Keep the machine running after the snapshot. Default `false`.                         |
| `unkernel` | `string`          | The unkernel version the machine runs, when it is an older build than this package's. |

### shuttle.resume(pod, options?)

Starts a machine from a pod, where it left off. Takes unkernel's `createKernel` options. `distro` reads the distro image from another place than the URL the pod recorded, such as a cached file. A pod frozen with a network card gets `shuttle.offline` unless you pass `net`.

`engine` restores a pod from an older unkernel build: `{ version, createKernel }` from that build. Install the build under an npm alias:

```sh
npm install unkernel-0.2.0-261127-3b71fa5@npm:unkernel@0.2.0-261127-3b71fa5
```

```js
import * as old from "unkernel-0.2.0-261127-3b71fa5";

let vm = await shuttle.resume(frozen, {
	engine: { version: "0.2.0-261127-3b71fa5", createKernel: old.createKernel },
});
```

### shuttle.send(vm, options?)

`suspend`, then [`blackbox.share`](/docs/blackbox/). Returns the share.

### shuttle.receive(link, options?)

[`blackbox.open`](/docs/blackbox/), then `resume`. Returns `{ vm, pod }`.

### shuttle.transmit(pod, channel, options?)

Sends a pod over a channel in 64 KiB chunks, no faster than the channel drains.

### shuttle.accept(channel, options?)

Receives one pod sent with `transmit`. It decrypts while the pod arrives.

| Option     | Type                     |                                                          |
| ---------- | ------------------------ | -------------------------------------------------------- |
| `key`      | `string`                 | A pod key both sides know.                               |
| `max`      | `number`                 | The largest pod `accept` takes, in bytes. Default 1 GiB. |
| `progress` | `(bytes, total) => void` | Called as chunks move.                                   |

### shuttle.offline

A network that refuses every connection and lookup: for a pod frozen with a network card, on a machine that gives it none.
