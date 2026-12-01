---
title: CLI
summary: Boot a machine in your own terminal, freeze it into a link, or restore a link someone sent, with the cryosleep command.
group: Packages
order: 8
---

```sh
npx cryosleep run
```

Or install it:

```sh
npm install --global cryosleep
```

## Commands

| Command                 |                                                    |
| ----------------------- | -------------------------------------------------- |
| `cryosleep run`         | Boots a machine here and attaches to it.           |
| `cryosleep open <link>` | Restores a shared machine here and attaches to it. |
| `cryosleep login`       | Signs in with GitHub.                              |
| `cryosleep logout`      | Forgets the sign-in.                               |

`Ctrl-]` detaches from the machine.

## Options

| Option           |                                                        |                                                            |
| ---------------- | ------------------------------------------------------ | ---------------------------------------------------------- |
| `-d`, `--distro` | `alpine` or `debian`.                                  | Default `alpine`.                                          |
| `-m`, `--memory` | Guest memory in MiB.                                   | Default `1024`.                                            |
| `-s`, `--share`  | `run`: freeze the machine into a link when you detach. |                                                            |
| `-x`, `--exec`   | `open`: run one command, print its output, and exit.   |                                                            |
| `--offline`      | `run`: boot without a network.                         |                                                            |
| `--net`          | `open`: give the restored machine a network.           | Off by default: a stranger's pod could reach your network. |
| `--api`          | The API.                                               | Default `https://api.cryosleep.dev`.                       |

## Examples

Boot Debian with 2 GiB, and share it when you leave:

```sh
cryosleep run --distro debian --memory 2048 --share
```

Run one command in a machine someone sent, without attaching:

```sh
cryosleep open "https://cryosleep.dev/b/…#AGE-SECRET-KEY-1…" --exec "cat /root/notes"
```

Keep the link in quotes: its key is after the `#`.
