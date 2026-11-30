# @cryosleep/preflight

> Every pull request gets a running machine with the branch already built.

Reviewing a PR usually means reading a diff and _imagining_ it. preflight runs in CI, boots a machine, copies your project in, runs your setup, starts your dev server, and freezes the whole thing into a link. Then it comments that link on the PR.

Reviewers click it and the branch is already built & running in their browser. No clone, no install, no "works on my machine" :sweat_smile: When the PR closes, its pods get cleaned up.

## Usage

```yaml
on:
  pull_request:
    types: [opened, synchronize, reopened, closed]

permissions:
  contents: read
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

`id-token: write` lets preflight sign in as your repo, so there's no secret to manage.

| Input    | Description                                     | Default                     |
| -------- | ----------------------------------------------- | --------------------------- |
| `run`    | Prepares the machine, in the project folder     |                             |
| `start`  | Left running in its own terminal (a dev server) |                             |
| `distro` | `alpine` or `debian`                            | `debian`                    |
| `memory` | Guest memory in MiB                             | `1024`                      |
| `api`    | The cryosleep API                               | `https://api.cryosleep.dev` |
| `web`    | Where links open                                | `https://cryosleep.dev`     |

## From code

```
$ npm install --save @cryosleep/preflight
```

```js
import * as preflight from "@cryosleep/preflight";

let frozen = await preflight.build({
  root: ".",
  run: "npm ci && npm run build",
  start: "npm run dev",
});
```

`build` gives you a [pod](https://cryosleep.dev/docs/pod/); `prepare` also uploads it. Details at **[cryosleep.dev/docs/preflight](https://cryosleep.dev/docs/preflight/)**.

Curious what a reviewer sees? [Open a PR's machine](https://cryosleep.dev/d/preflight).

## License

MIT © [Luke Edwards](https://lukeed.com)
