# @cryosleep/bridge

> One machine, many people at the keyboard.

A bridge **room** puts everyone who knows its secret at the same machine. One person hosts: the machine runs in _their_ tab, and everyone else shares its terminals through [intercom](https://cryosleep.dev/docs/intercom/). When the host wants out, they hand the machine to someone else &mdash; it freezes, hops over the peer connection with [shuttle](https://cryosleep.dev/docs/shuttle/), and keeps running on their end.

Peers talk directly over WebRTC. When that fails, frames go through the room server, but they're signed & encrypted with keys from the room secret, so the server can't read a thing.

- Rooms from a link: `https://cryosleep.dev/r#<secret>`
- Peer to peer, with an encrypted relay fallback
- Host hand-off, mid-command
- Viewers follow the host around automatically

## Install

```
$ npm install --save @cryosleep/bridge
```

## Usage

```js
import * as bridge from "@cryosleep/bridge";

// host
let room = await bridge.create({ token, name: "ripley" });
let hosting = bridge.serve(room, vm);
console.log(room.link);

// crew
let crew = await bridge.join(bridge.parse(link), { name: "dallas" });
bridge.view(crew, { name: "dallas", client: (c) => show(c) });
bridge.follow(crew, {
  resume: (p) => shuttle.resume(p),
  hosting: (h) => showYourOwn(h),
});

// later, pass it on
await bridge.handoff(room, hosting, peerId, { distro });
```

## API

Rooms, options & every event are at **[cryosleep.dev/docs/bridge](https://cryosleep.dev/docs/bridge/)**.

Try it with [two seats in one tab](https://cryosleep.dev/d/crew) &mdash; or copy the seat link into another tab.

## License

MIT © [Luke Edwards](https://lukeed.com)
