---
title: Quick start
summary: Boot a machine, freeze it into a pod, and resume it somewhere else, from the command line or from code.
group: Start
order: 2
---

## From the command line

Boot a machine in your terminal:

```sh
npx cryosleep run
```

Detach with `Ctrl-]`. To get a link that anyone can restore, freeze the machine when you detach:

```sh
npx cryosleep run --share
```

Open a link that someone sent you:

```sh
npx cryosleep open "https://cryosleep.dev/b/…#AGE-SECRET-KEY-1…"
```

Put the link in quotes: the key after `#` is part of it. See [CLI](/docs/cli/).

## From code

Install unkernel and the packages you need:

```sh
npm install unkernel @cryosleep/pod @cryosleep/shuttle
```

Boot a machine, run a command in it, and freeze it:

```ts
import { createKernel } from "unkernel";
import * as pod from "@cryosleep/pod";
import * as shuttle from "@cryosleep/shuttle";

let vm = await createKernel({ memoryMiB: 256 });
await vm.exec("sh", ["-c", "echo hello > /root/note"]);

let frozen = await shuttle.suspend(vm);
let { stream, key } = await pod.seal(frozen);
```

`stream` is the encrypted pod, and `key` opens it. Save both, or send them. To resume it:

```ts
let opened = await pod.open(stream, key);
let again = await shuttle.resume(opened);
let note = await again.exec("cat", ["/root/note"]);
console.log(note.stdout); // "hello"
```

To share a pod as a link in one step, see [blackbox](/docs/blackbox/).

## Pin unkernel

A pod resumes only on the unkernel build that froze it. unkernel publishes often, so pin an exact version, and keep the same version wherever your pods restore:

```json [package.json]
{
	"dependencies": {
		"unkernel": "0.3.0-261130-3ef745b"
	}
}
```

`pod.mismatch()` tells you why a pod can't resume before you try.
