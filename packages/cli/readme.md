# cryosleep

> A real Linux machine in your terminal, that freezes into a link.

The `cryosleep` CLI boots an [unkernel](https://github.com/pithings/unkernel) machine right in your terminal. When you're done, freeze it into a link and send it to someone. Got a link? Restore it locally and poke around.

## Install

```
$ npm install --global cryosleep
```

Or just run it:

```
$ npx cryosleep run
```

## Usage

```
$ cryosleep --help

  Usage
    cryosleep run [options]       Boot a machine here and attach to it
    cryosleep open <link>         Restore a shared machine here and attach to it
    cryosleep login               Sign in with GitHub
    cryosleep logout              Forget the sign-in

  Options
    -d, --distro     alpine or debian  (default alpine)
    -m, --memory     Guest memory in MiB  (default 1024)
    -s, --share      run: freeze the machine into a link when you detach
    -x, --exec       open: run one command instead of attaching, then exit
        --offline    run: boot without network
        --net        open: give the restored machine network (off by default: a stranger's pod could reach your LAN)
        --api        API origin  (default https://api.cryosleep.dev)
    -v, --version    Displays current version
    -h, --help       Displays this message

  Ctrl-] detaches from the machine.
```

## Examples

```sh
# debian with 2 GiB, shared as a link when you detach
$ cryosleep run --distro debian --memory 2048 --share

# run one command in a machine someone sent
$ cryosleep open "https://cryosleep.dev/b/…#AGE-SECRET-KEY-1…" --exec "cat /root/notes"
```

> **Note:** Quote the link! Its key lives after the `#`.

More at **[cryosleep.dev/docs/cli](https://cryosleep.dev/docs/cli/)**.

## License

MIT © [Luke Edwards](https://lukeed.com)
