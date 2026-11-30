---
title: bridge
summary: One machine, many people at the keyboard. Rooms connect peers with WebRTC, share the host's terminals, and pass the machine itself from hand to hand.
group: Packages
order: 5
---

```sh
npm install @cryosleep/bridge
```

A bridge **room** connects the people who know its secret. One of them hosts: the machine runs in their tab, and everyone else views its terminals through [intercom](/docs/intercom/). The host can hand the machine to another peer: it freezes, travels over the peer connection with [shuttle](/docs/shuttle/), and resumes with them, mid-command.

Peers connect directly with WebRTC. Until a direct connection opens, and wherever one fails, frames go through the room server, signed and encrypted with keys from the room secret, so the server can't read them.

<a class="demo-link" href="/d/crew"><span class="badge">demo</span><span>Two seats in one room: type in either, then hand the machine over.&nbsp;→</span></a>

## Host a room

```ts
import * as bridge from "@cryosleep/bridge";

let room = await bridge.create({ token, name: "ripley" });
let hosting = bridge.serve(room, vm);
share(room.link); // https://cryosleep.dev/r#AGE-SECRET-KEY-1…
```

Signed in with a `token`, you can open 50 rooms a day, for 16 people each. Without one, each address gets 10 free rooms a day with no human check: each holds 4 people, relays up to 64 MB a day, and closes after an hour. Past those, a `turnstile` response opens 5 more. The room's secret is in the fragment of its link, and the server sees only its hash.

A room tells you when a limit stops something: `room.limits` says how many people it holds and when it closes, `watch()` gets a `{ t: "notice", message }` event when the relay runs out for the day, and `room.closed` resolves with the `code` and `reason` when the room ends your connection (for example, `4010` when a free room's hour is up).

## Join a room

```ts
let room = await bridge.join(bridge.parse(link)!, { name: "dallas" });

bridge.view(room, {
	name: "dallas",
	client: (c) => show(c), // an intercom client of whoever hosts
});

bridge.follow(room, {
	resume: (p) => shuttle.resume(p),
	hosting: (h) => showYourOwn(h), // the machine was handed to you
});
```

`view` connects to the host now, and to each new host after a hand-off. `follow` waits for the machine to come to you.

## Hand the machine over

```ts
await bridge.handoff(room, hosting, peerId, { distro });
```

The machine stops sharing, freezes, travels to `peerId` encrypted with the room secret, and the host role passes to them. Pass the `distro` of a machine that booted from one; a machine that was handed to you knows its own.

## API

### bridge.create(options?)

Opens a room and joins it. Returns a `Room`.

### bridge.join(secret, options?)

Joins the room of `secret`. Returns a `Room`.

### bridge.parse(link)

The secret in a room link, or `undefined`.

### bridge.serve(room, vm, host?)

Claims the host role and shares the machine's terminals with every peer, now and later. Pass the intercom `host` that already serves your own tab, so everyone shares the same sessions.

### bridge.view(room, { name, client })

Views the host's terminals, and moves to the new host after a hand-off.

### bridge.follow(room, { resume, hosting, progress? })

Takes the machine when it is handed to you, resumes it, adopts its terminals, and hosts.

### bridge.handoff(room, hosting, to, options?)

Hands the machine to peer `to`. Options: `distro`, `progress`.

### Room

| Field             |                                                                             |
| ----------------- | --------------------------------------------------------------------------- |
| `you`             | Your peer id.                                                               |
| `secret`, `link`  | The room secret, and the link that holds it.                                |
| `peers()`         | The others in the room: `{ id, name }`.                                     |
| `host()`          | Who hosts now, or `null`.                                                   |
| `watch(listener)` | Calls `listener` when peers come and go, and when the host changes.         |
| `limits`          | `{ peers, closes }`: how many people it holds, and when a free room closes. |
| `closed`          | Resolves with `{ code, reason }` when the room ends this connection.        |
| `close()`         | Leaves the room.                                                            |

### Options

| Option               | Type                            |                                                                                     |
| -------------------- | ------------------------------- | ----------------------------------------------------------------------------------- |
| `api`, `web`         | `string`                        | The API, and where links open.                                                      |
| `name`               | `string`                        | How others see you.                                                                 |
| `token`, `turnstile` | `string`                        | To open a room.                                                                     |
| `relay`              | `"auto" \| "always" \| "never"` | `"always"` skips WebRTC; `"never"` waits for a direct connection. Default `"auto"`. |
