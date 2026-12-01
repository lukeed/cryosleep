---
title: pod
summary: A running machine as one encrypted file. Freeze a machine's memory, processes, and terminals into a pod, then open the pod anywhere the same unkernel build runs.
group: Packages
order: 1
---

```sh
npm install @cryosleep/pod
```

A pod holds an unkernel snapshot and a small manifest: the unkernel version, the distro, memory, CPUs, and the terminal sessions to attach to after a restore. `seal` compresses it with gzip and encrypts it with an [age](https://age-encryption.org) key. Without the key, a pod is random bytes.

<a class="demo-link" href="/d/pod"><span class="badge">demo</span><span>A machine frozen while a counter ran. It restores and keeps counting.&nbsp;→</span></a>

## Freeze and seal

```ts
import { createKernel } from "unkernel";
import * as pod from "@cryosleep/pod";

let vm = await createKernel({ memoryMiB: 256 });
let snapshot = await vm.snapshot({ stop: true });

let frozen = pod.create(snapshot, { title: "my machine" });
let sealed = await pod.seal(frozen);
// sealed.stream: the encrypted pod
// sealed.key: "AGE-SECRET-KEY-1…"
```

To freeze a machine that runs, [`shuttle.suspend`](/docs/shuttle/#shuttlesuspendvm-options) is simpler: it retries the snapshot while terminal data is in flight.

## Open

```ts
let opened = await pod.open(sealed.stream, sealed.key);
let again = await createKernel({ restore: opened.snapshot });
```

`open` takes a `ReadableStream`, a `Uint8Array`, or a `Blob`. It rejects a wrong key, a damaged file, and a pod of another format.

## API

### pod.create(snapshot, options?)

Returns a pod for an unkernel snapshot. The manifest records the unkernel version that took it.

| Option     | Type              |                                                                                       |
| ---------- | ----------------- | ------------------------------------------------------------------------------------- |
| `title`    | `string`          | A name for people. It is encrypted with the rest.                                     |
| `distro`   | `Manifest.Distro` | The distro the machine booted: `name`, `url`, `sha256`, and `size`.                   |
| `sessions` | `string[]`        | The terminal sessions to attach to after a restore. Default: the snapshot's.          |
| `unkernel` | `string`          | The unkernel version that took the snapshot. Default: the one this package runs with. |

### pod.seal(pod, key?)

Compresses and encrypts a pod. Returns `{ stream, key, public }`. Without `key`, it makes a new one. `public` is what a server may know: the format, a hash of the kernel build, the distro name, memory, and CPUs.

### pod.open(input, key)

Decrypts and reads a pod. Returns `{ manifest, snapshot }`.

### pod.key()

Returns a new key, safe to put in a URL fragment.

### pod.mismatch(manifest, version?)

Returns why a pod can't resume with unkernel `version`, or `undefined` when it can. Default: the unkernel this package runs with. The kernel checks the exact build again when it restores.

### pod.describe(manifest)

Returns the `public` description of a manifest, as `seal` does.

## Where a pod can resume

- **The same unkernel version.** A pod restores only on the kernel build that made it. Pin an exact unkernel version. To restore pods from an older build, install it next to the current one under an npm alias, and pass it to [`shuttle.resume`](/docs/shuttle/) as `engine`.
- **The same distro image, from the same kind of source.** unkernel checks a distro's content, and also the freshness stamp of where it read it: a file's modified time, or an HTTP `ETag`. A pod frozen from a local file refuses the same image over HTTP. Freeze against the URL your readers will use.
