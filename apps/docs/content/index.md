---
title: Introduction
summary: cryosleep runs real Linux machines in a browser tab or in Node and Bun, freezes them into encrypted files, and moves and shares them. These docs cover the packages that do it.
group: Start
order: 1
---

A cryosleep machine is a real Linux kernel, compiled to WebAssembly by [unkernel](https://github.com/pithings/unkernel). It boots in a browser tab, in Node, or in Bun, with no install and no server that runs it for you.

A running machine can freeze into a **pod**: one encrypted file that holds its memory, its processes, and its terminals. The pod restores anywhere the same unkernel build runs, and the machine carries on from the same instruction. A program that was counting keeps counting.

[cryosleep.dev](/) is built from these packages. Each one does one job, and you can use each one on its own.

## The packages

| Package                                    | What it does                                                                           |
| ------------------------------------------ | -------------------------------------------------------------------------------------- |
| [`@cryosleep/pod`](/docs/pod/)             | Freezes a machine into one encrypted file, and opens that file again.                  |
| [`@cryosleep/blackbox`](/docs/blackbox/)   | Uploads a pod and gives you a link. Whoever opens the link gets the machine.           |
| [`@cryosleep/shuttle`](/docs/shuttle/)     | Moves a running machine: it stops in one place and carries on in another.              |
| [`@cryosleep/intercom`](/docs/intercom/)   | Shares a machine's terminals with any number of viewers, over any message channel.     |
| [`@cryosleep/bridge`](/docs/bridge/)       | Puts several people at one machine, peer to peer, and passes the machine between them. |
| [`@cryosleep/preflight`](/docs/preflight/) | Gives each pull request a running machine with the branch already built.               |
| [`@cryosleep/wisp`](/docs/wisp/)           | Gives a machine in a browser TCP and UDP, over one WebSocket.                          |
| [`cryosleep`](/docs/cli/)                  | The command line: boot, freeze, and restore machines in your own terminal.             |

## How they fit together

- **pod** is the file format. Every other package that freezes or restores a machine uses it.
- **blackbox** stores pods behind links. **shuttle** uses blackbox to move a machine through a link, or a pod over a direct channel.
- **intercom** shares terminals. **bridge** connects people with WebRTC and runs intercom and shuttle over those connections.
- **preflight** uses pod and blackbox in CI. **wisp** gives a machine its network.

## Keys stay in the link

A pod is encrypted with an [age](https://age-encryption.org) key before it leaves your machine. A blackbox link carries the key in its fragment, after the `#`, and browsers never send the fragment to a server. The cryosleep API stores only encrypted bytes, and it can't open them.
