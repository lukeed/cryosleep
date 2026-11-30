# @cryosleep/intercom

> Share a machine's terminals with everyone, over any message channel.

intercom runs a **host** next to an [unkernel](https://github.com/pithings/unkernel) machine and a **client** for each viewer. Everyone on a session sees the same screen. It doesn't care how messages get there: a WebRTC data channel, a WebSocket, or plain memory all work.

- Late joiners get the scrollback first
- The terminal fits the _smallest_ screen watching it
- Knows who's on which terminal, and who's typing
- Replays history without the shell's old terminal questions, so nobody answers them twice
- A viewer that falls behind skips ahead instead of buffering forever

## Install

```
$ npm install --save @cryosleep/intercom
```

## Usage

```js
import * as intercom from "@cryosleep/intercom";

let host = intercom.host(vm);
host.join(channel); // once per viewer

let client = await intercom.client(channel, { name: "ripley" });
let term = await client.open({ cols: 100, rows: 30 });

term.output.pipeTo(yourTerminal);
term.write("uname -a\n");

client.watch((sessions) => {
	for (let s of sessions) {
		console.log(s.title, s.crew, s.typing);
	}
});
```

Hosting _and_ viewing in the same tab? `intercom.pair()` gives you two connected channels in memory.

## API

**[cryosleep.dev/docs/intercom](https://cryosleep.dev/docs/intercom/)** has it all.

To see it live, [sit two seats at one machine](https://cryosleep.dev/d/crew).

## License

MIT © [Luke Edwards](https://lukeed.com)
