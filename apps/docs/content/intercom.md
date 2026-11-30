---
title: intercom
summary: Share a machine's terminals with any number of viewers over any message channel, with scrollback for late joiners, a size that fits the smallest screen, and who is typing where.
group: Packages
order: 4
---

```sh
npm install @cryosleep/intercom
```

intercom runs a **host** next to the machine, and a **client** for each viewer. Every viewer of a session sees the same screen. The terminal takes the size of the smallest viewer, and a viewer who joins late gets the scrollback first. Each session lists who is on it and who is typing.

The host and its clients talk over a `Channel`: anything that carries ordered messages, such as a WebRTC data channel, a WebSocket, or memory.

<a class="demo-link" href="/d/crew"><span class="badge">demo</span><span>Two seats at one machine: type in one and watch the other.&nbsp;→</span></a>

## Host and viewers

```ts
import * as intercom from "@cryosleep/intercom";

let host = intercom.host(vm);
host.join(channel); // once for each viewer

let client = await intercom.client(channel, { name: "ripley" });
let term = await client.open({ cols: 100, rows: 30 });
term.output.pipeTo(toYourTerminal);
term.write("uname -a\n");
```

`open` without `session` starts a new shell. With `session`, it views a shell that runs already:

```ts
let [first] = client.sessions();
let term = await client.open({ cols: 80, rows: 24, session: first.id });
```

For a host that is also a viewer, as in a browser tab, connect them in memory:

```ts
let [a, b] = intercom.pair();
host.join(a);
let client = await intercom.client(b, { name: "host" });
```

## Who is where

`client.sessions()` and `client.watch()` give each session's state:

```ts
client.watch((sessions) => {
	for (let s of sessions) {
		console.log(s.title, s.crew, s.typing ?? "nobody typing");
	}
});
```

| Field          |                                               |
| -------------- | --------------------------------------------- |
| `id`, `title`  | The session.                                  |
| `cols`, `rows` | Its size now: the smallest among its viewers. |
| `viewers`      | How many view it.                             |
| `crew`         | Their names.                                  |
| `typing`       | Who typed into it last, until they pause.     |

## History without old questions

A shell asks the terminal questions: where the cursor is, what the terminal can do. A terminal that replays history would answer them again, as typed input. The host takes those questions out of the scrollback that it replays. Live questions still reach every viewer.

## API

### intercom.host(vm, options?)

Shares the terminals of an unkernel machine. Returns `{ join, adopt, sessions, close }`.

| Option       | Type     |                                                                                       |
| ------------ | -------- | ------------------------------------------------------------------------------------- |
| `scrollback` | `number` | Bytes of output kept per session for late viewers. Default 256 KiB.                   |
| `limit`      | `number` | The most sessions at once. Default `9`.                                               |
| `typing`     | `number` | How long after a viewer's last key they still count as typing, in ms. Default `1500`. |

- `host.join(channel)` serves one viewer until the channel closes.
- `host.adopt(ids)` takes over sessions that already run in the guest, as after a [resume](/docs/shuttle/).
- `host.close()` stops sharing. The sessions keep running, so another host can adopt them.

### intercom.client(channel, options?)

Connects to a host. Resolves once the host says hello. `name` is how others see this viewer.

- `client.open({ cols, rows, session?, title? })` returns a `Term`: `output`, `write()`, `resize()`, `leave()`, and `ended`.
- `client.sessions()` and `client.watch(listener)` give the sessions.
- `client.name` is this viewer's name.

### intercom.pair()

Two connected channels in memory.
