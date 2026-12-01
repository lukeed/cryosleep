# @cryosleep/pod

> A running Linux machine as one encrypted file.

A pod is a whole [unkernel](https://github.com/pithings/unkernel) machine, frozen _mid-whatever_: memory, processes, terminals, all of it. It's gzipped & sealed with an [age](https://age-encryption.org) key, so without the key it's just noise.

Restore it anywhere unkernel runs and the machine picks up from the same instruction. A loop that was counting keeps counting :tada:

- One file: snapshot + a tiny manifest (kernel, distro, memory, CPUs, terminal sessions)
- Encrypted with age; keys are safe to drop in a URL `#fragment`
- Tells you _why_ a pod can't resume, before you try

## Install

```
$ npm install --save @cryosleep/pod
```

## Usage

```js
import { createKernel } from "unkernel";
import * as pod from "@cryosleep/pod";

let vm = await createKernel({ memoryMiB: 256 });
let snapshot = await vm.snapshot({ stop: true });

// freeze & seal
let sealed = await pod.seal(pod.create(snapshot, { title: "my machine" }));
// sealed.stream: the encrypted pod
// sealed.key: "AGE-SECRET-KEY-1…"

// …later, anywhere
let opened = await pod.open(sealed.stream, sealed.key);
let again = await createKernel({ restore: opened.snapshot });
```

> **Note:** A pod resumes only on the exact unkernel build that made it. Pin `unkernel` to an exact version, everywhere your pods restore. `pod.mismatch(manifest)` says what's off.

## API

`create`, `seal`, `open`, `key`, `describe`, and `mismatch`. They're all documented at **[cryosleep.dev/docs/pod](https://cryosleep.dev/docs/pod/)**.

Want to see one restore? [Here's a counter that kept counting](https://cryosleep.dev/d/pod).

## License

MIT © [Luke Edwards](https://lukeed.com)
