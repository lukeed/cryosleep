<div align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="brand/readme-header-light.svg" />
    <img src="brand/readme-header.svg" alt="cryosleep: a real VM in a tab" width="640" />
  </picture>
</div>

# cryosleep

> A real VM in a tab.

cryosleep boots a real Linux machine in your browser (or Node), then lets you freeze it _mid-whatever_ into an encrypted pod. Send the pod as a link, move it to another device, or put a crew on the same machine. It's all built on [unkernel](https://github.com/pithings/unkernel), a real Linux kernel compiled to WebAssembly.

- **Real Linux:** Alpine or Debian, unmodified. Your shell, your processes, your files.
- **Freeze anything:** a pod is the whole machine, sealed with [age](https://age-encryption.org) in your tab. The key rides in the link's `#fragment`, so the server only ever stores ciphertext.
- **Small:** an idle Alpine pod is ~6 MB.
- **No servers to babysit:** machines run on the people using them. The API just stores pods and introduces peers.

## The crew

| Package                                      | What it does                                                           |
| -------------------------------------------- | ---------------------------------------------------------------------- |
| [`@cryosleep/pod`](packages/pod)             | The pod format: snapshot + distro + kernel, gzipped & encrypted        |
| [`@cryosleep/intercom`](packages/intercom)   | Shared terminals over any message channel, with scrollback & sizing    |
| [`@cryosleep/blackbox`](packages/blackbox)   | Share a frozen machine as a link, and open one                         |
| [`@cryosleep/shuttle`](packages/shuttle)     | Move a running machine between devices                                 |
| [`@cryosleep/bridge`](packages/bridge)       | Multiplayer machines over WebRTC, with host hand-off                   |
| [`@cryosleep/preflight`](packages/preflight) | A GitHub Action: every PR gets a machine with the branch already built |
| [`cryosleep`](packages/cli)                  | The CLI: `cryosleep run`, `cryosleep open <link>`                      |
| [`@cryosleep/wisp`](packages/wisp)           | A Wisp v2 client and server (v1 fallback) for Bun, Node and Workers    |

## Try it

Head to **[cryosleep.dev](https://cryosleep.dev)** and hit _Thaw_. Or, from a terminal:

```sh
$ bunx cryosleep run --share
$ bunx cryosleep open "https://cryosleep.dev/b/…#AGE-SECRET-KEY-1…"
```

## Preflight

```yaml
on: [pull_request]
permissions:
  id-token: write
  pull-requests: write
jobs:
  preflight:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: lukeed/cryosleep/packages/preflight@main
        with:
          run: npm ci && npm run build
          start: npm run dev
```

Reviewers get a comment with a link. They click it, and the branch is _already_ built & running in their browser. When the PR closes, its pods go away.

## Limits

- CPU-heavy work is slow: user programs run on an emulated aarch64 CPU.
- Pods restore only on the same unkernel build that made them.
- Browsers need JSPI (Chrome 137+, Firefox 153+, Safari 27+).

## License

MIT © [Luke Edwards](https://lukeed.com)
