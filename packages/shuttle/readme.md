# @cryosleep/shuttle

> Move a running machine between devices, mid-command.

Start a build on your laptop, then watch it finish on your phone. shuttle freezes the machine, carries it, and resumes it on the other side. Nothing restarts &mdash; the processes just _continue_.

It goes through a link (via [blackbox](https://cryosleep.dev/docs/blackbox/)) or straight over any channel you already have, like a WebRTC data channel.

- `send` & `receive` for links; `transmit` & `accept` for channels
- Only one copy runs: the machine stops where it left
- Retries a snapshot while terminal data is still in flight
- A machine that had a network restores offline unless you give it one

## Install

```
$ npm install --save @cryosleep/shuttle
```

## Usage

```js
import * as shuttle from "@cryosleep/shuttle";

// through a link
let { url } = await shuttle.send(vm, { token });
let { vm: again } = await shuttle.receive(url);

// or over a channel both sides share
await shuttle.transmit(await shuttle.suspend(vm), channel, { key: secret });
let arrived = await shuttle.accept(channel, { key: secret });
let resumed = await shuttle.resume(arrived);
```

> **Note:** Without a shared `key`, a fresh one travels with the pod. That's only OK on a channel that's direct _and_ encrypted.

## API

Every function & option is at **[cryosleep.dev/docs/shuttle](https://cryosleep.dev/docs/shuttle/)**.

Have a phone nearby? [Move a counting machine to it](https://cryosleep.dev/d/shuttle).

## License

MIT © [Luke Edwards](https://lukeed.com)
