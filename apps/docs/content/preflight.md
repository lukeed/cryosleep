---
title: preflight
summary: Give every pull request a running machine with the branch already built. Reviewers thaw it and try the change instead of reading it.
group: Packages
order: 6
---

preflight runs in CI. It boots a machine, copies the project in, runs your setup command, starts your dev server, freezes the machine, and comments a link on the pull request. A reviewer opens the link, and the branch runs in their browser, built and serving.

<a class="demo-link" href="/d/preflight"><span class="badge">demo</span><span>The machine a sample pull request got, with its site running.&nbsp;→</span></a>

## GitHub Actions

```yaml [.github/workflows/preflight.yml]
name: preflight

on:
  pull_request:
    types: [opened, synchronize, reopened, closed]

permissions:
  contents: read
  id-token: write
  pull-requests: write

jobs:
  preflight:
    runs-on: ubuntu-24.04
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v7
      - uses: lukeed/cryosleep/packages/preflight@main
        with:
          run: npm ci && npm run build
          start: npm run dev
```

`id-token: write` lets preflight sign in to the cryosleep API as your repository, with no secret to store. When the pull request closes, the same workflow deletes its pods.

| Input    |                                                          | Default                     |
| -------- | -------------------------------------------------------- | --------------------------- |
| `run`    | Prepares the machine, in the project folder.             |                             |
| `start`  | Stays running in its own terminal, such as a dev server. |                             |
| `distro` | `alpine` or `debian`.                                    | `debian`                    |
| `memory` | Guest memory in MiB.                                     | `1024`                      |
| `api`    | The cryosleep API.                                       | `https://api.cryosleep.dev` |
| `web`    | Where links open.                                        | `https://cryosleep.dev`     |

The `url` output is the link.

## From code

```sh
npm install @cryosleep/preflight
```

```ts
import * as preflight from "@cryosleep/preflight";

let frozen = await preflight.build({
  root: ".",
  run: "npm ci && npm run build",
  start: "npm run dev",
  distro: "alpine",
});
```

`build` returns a [pod](/docs/pod/). `prepare` takes the same options plus `token`, and uploads it with [blackbox](/docs/blackbox/). `clean({ repo, pr, token })` deletes the pods of a pull request.

The machine boots from the site's own copy of the distro, so the pod thaws in a browser that reads the same image. Set `web` to your own site to serve your own.
