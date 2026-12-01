# cryosleep

Running Linux machines (unkernel, in the browser or Node) that freeze into encrypted pods, move, and share. Packages live in `packages/`, the Cloudflare Workers in `apps/`.

## Verify

Before every commit:

1. `tidy check` passes. [tidy](https://tidy.lukeed.com) (config in `tidy.jsonc`) formats every file git does not ignore; `bun fmt` (`tidy up`) rewrites them. The SVGs are pixel art: each starts with `<!-- prettier-ignore -->`, so tidy keeps them as written.
2. Type checks pass: `bun check`, `bun check -p apps/api`, `bun check -p apps/tcp`, `bun check -p apps/web`, `bun check -p apps/web/tsconfig.worker.json`.
3. `bun run build` and `bun run --cwd apps/docs build` pass.
4. `bun test` passes. It boots real VMs, runs the API in Miniflare, and drives headless Chromium (`bunx playwright install chromium` once). About a minute.

Done when every command exits 0. Run each one on its own, or with `set -o pipefail`: piping a check into `tail` hides its exit code.

## Tests

- Each test file sets `setDefaultTimeout` at its top. A default set from a shared helper module does not survive bun's per-file reset, and a timed-out test tears down the shared Miniflare process for the tests after it.
- `apps/api/src/testing.ts` runs the API worker in Miniflare with fresh D1, R2 and Durable Objects. Its `outbound` function answers the worker's own fetches (GitHub, Turnstile, the OIDC key set).
- Wait for a booted guest (`await vm.exec("true")`) before `snapshot()`; a snapshot during boot can hang.

## unkernel

Pinned to an exact version everywhere: it publishes daily, and a pod restores only on the kernel build that made it. The web app keeps older builds, so links made on them still restore: each is an `unkernel-<version>` npm alias in `apps/web/package.json` with an entry in `KEPT` (`apps/web/src/lib/engines.ts`), and its distro images stay in R2 under `<version>/`. To upgrade:

1. Add the old pin to `apps/web` as an alias (`"unkernel-<old>": "npm:unkernel@<old>"`) and to `KEPT`, with `CURRENT`'s `build`.
2. Change every pin together, and set `CURRENT`'s `build` to the new kernel's hash: `src/lib/engines.test.ts` prints it.
3. Upload the new release's `distros.json`, `alpine.erofs` and `debian.erofs` to `cryosleep-distros/<new>/`, and push so the site serves them before the next step. Builds read distro images from there (`assets`, and the tests in CI through `UNKERNEL_RELEASE_URL`), and from the GitHub release only while R2 does not have the version.
4. Rebuild the demo pods (see Demos) and upload them.
5. Run Verify. Done when it passes: `src/lib/demos.test.ts` fails while a demo still carries the old pin, and `src/lib/engines.test.ts` while an alias and `KEPT` disagree.

A link lasts at most 30 days, so drop a kept build (alias, `KEPT` entry, R2 folder) 30 days after it stops being the pin.

A pod also restores only where its distro image comes from the same kind of source it froze with: a pod frozen from a local file refuses the same image over HTTP. Anything that freezes a pod for the browser (preflight, the demos) boots from `https://cryosleep.dev/distros/<version>/<name>.erofs`. The check covers the image's URL too, so the web app reads a pod's image from the `/distros/` path it recorded when that path is on this site. The top-level `/distros/<name>.erofs` holds 0.2.0-261127-3b71fa5's images, which pods made before versioned paths recorded: keep them while that build is kept.

## Demos

The front page's Ecosystem section lists every package with its install command, and a DEMO link where it has one: `/d/pod`, `/d/blackbox`, `/d/shuttle` and `/d/preflight` thaw a demo pod, and `/d/crew` seats two people at one machine. Each demo page shows what to try above the running machine (`PAGES` in `apps/web/src/lib/demos.ts`). `bun run --cwd apps/web demos` freezes the demo pods (preflight's from `apps/web/demos/starboard`) into `apps/web/.demos/` and writes `apps/web/src/demos.json`, which ships each pod's file name and key: demos are public. Commit `demos.json`, then upload each pod with the commands it prints (`bunx wrangler r2 object put cryosleep-distros/demos/<file> …`) before the deploy. The web worker serves `/demos/*` from R2; `vite` serves them from `.demos/`, but a pod frozen against cryosleep.dev thaws only there.

## Solid 2

The web app is Solid 2.0. `onSettled` returns its cleanup function (`onCleanup` inside it throws). After a signal change that must render before the next line runs, call `flush()`.

## Local development

- API: `bunx wrangler dev --ip 127.0.0.1 --port 8799 --var WEB_ORIGIN:http://127.0.0.1:5173 --var API_ORIGIN:http://127.0.0.1:8799` in `apps/api`, after `bunx wrangler d1 migrations apply cryosleep --local`. `.dev.vars` holds `TOKEN_SECRET`, `TURNSTILE_SECRET` (Cloudflare's test secret `1x0000000000000000000000000000000AA`) and `GITHUB_CLIENT_SECRET`.
- TCP: `bunx wrangler dev --ip 127.0.0.1 --port 8798 --var LOCAL_DEV:1 --var API_ORIGIN:http://127.0.0.1:8799 --persist-to ../api/.wrangler/state` in `apps/tcp`, so it shares the API's local D1. Its `.dev.vars` holds the same `TOKEN_SECRET` as the API's. With `LOCAL_DEV`, a guest reaches your machine's `127.0.0.1` at `10.0.2.2`.
- Web: `bun run --cwd apps/web assets` once, then `VITE_API=http://127.0.0.1:8799 VITE_TCP=ws://127.0.0.1:8798/ bunx vite --host 127.0.0.1` in `apps/web`. Machines get a network only when you are signed in when they boot.
- Use `127.0.0.1`, not `localhost`: wrangler can bind one address family and the browser try the other.

## Docs

`apps/docs` is a [bongo](https://bongo.build) site, served at `cryosleep.dev/docs/`: one page per package in `content/`, plus an intro, a quick start, and the release notes (see Release). `$site.url` ends in `/docs/`, so every link and asset path starts with `/docs/`. `bun run --cwd apps/web build` builds it and copies it into the web app's `dist/docs/`, so the web worker serves it as static assets. `bun run --cwd apps/docs dev` serves it alone while you write.

Write the docs in plain technical English, the same as bongo's own. A package page starts with its install command, what it does, and its demo link, then its API. When a package's API changes, change its page in the same commit.

## Link previews

`apps/web/public/og/` holds the Open Graph cards: `site.png` for every page, `pod.png` for `/b/…` links and `room.png` for `/r`. `bun run --cwd apps/web og` renders them from `apps/web/og.ts` with Playwright's Chromium, the site fonts and the pixel art in `public/brand`; its output is committed. The same script renders the README's header, `brand/readme-header.png` (dark, at 2x), from the hero's copy and art: change the tagline or the verbs there and in `apps/web/src/pages/landing.tsx` together, then run it. The web worker rewrites the meta tags for `/b/*` and `/r` (`run_worker_first` in `apps/web/wrangler.jsonc`). A pod link's preview never describes the pod: its key stays in the fragment.

## Limits

`apps/api/src/limits.ts` holds them. A visitor who is not signed in gets `FREE` each day per address (10 rooms, 5 uploads) with no human check; past that the API answers 428 with `code: "check"`, and the web app shows Turnstile then retries (`attempt` in `apps/web/src/lib/credentials.ts`). Rooms opened that way are "free" size in `apps/api/src/room.ts`: 4 people, 64 MB of relay a day, closed after an hour. Every refusal carries a sentence a person can act on, plus a `code` (`check`, `limit`, `size`) and its details (`limit`, `resets`, `signIn`); the web app shows them in toasts and popovers, and rooms send `notice` events and close reasons (`apps/web/src/lib/limits.ts`). When you add a limit, give it the same.

## Analytics

The web app counts page views and eight custom events with [crowne](https://crowne.io): `thaw`, `share`, `invite`, `join`, `move`, `network:on`, `network:off` and `login` (`apps/web/src/lib/analytics.ts`). Props never carry a pod's id, link or key. Only the deploy build turns it on (`VITE_ANALYTICS=1`). The browser posts to `/e` on cryosleep.dev, and the web worker forwards to crowne with the `CROWNE_KEY` secret (a key with `events:write`) for the site in the `CROWNE_SITE` var. Without both, the worker drops events with a 204.

## Release

A `v*` tag publishes every package in `packages/` to npm at that one version, with npm trusted publishing: the `publish` job in `.github/workflows/ci.yml` runs after Verify passes on the tag. To release:

1. Set `version` in every `packages/*/package.json` to the new version.
2. Write the notes in `apps/docs/content/releases/v<version>.md`, with `title` (the tag), `summary`, `group: Releases` and `date`. A `date` after the build makes the page a draft. The GitHub release gets the page's body, with its site links made absolute.
3. Commit, then tag `v<version>` and push the commit and the tag.

Done when the job is green and npm has every package at the new version. A prerelease (`v1.0.0-rc.1`) publishes under its identifier (`rc`) as the dist-tag, and its GitHub release is a prerelease. A rerun skips each package npm already has at that version. Every other run, on a push or a pull request, takes the same steps with `--dry-run`: it packs each package, checks each tarball (its name and version, no `workspace:` range, every file its entry points name), runs `npm publish --dry-run` for each package npm does not have at that version yet, and builds the release body. So the publish path is proven before you tag. `bun pm pack` changes each `workspace:*` range to the exact version. Each package's trusted publisher on npmjs.com names `lukeed/cryosleep` and `ci.yml`. npm accepts a trusted publisher only for a package that exists, so a new package needs one manual publish first.

## Deploy

A push to `main` deploys what changed: `.github/workflows/ci.yml` runs Verify, builds the web app, then runs `deploy.ts` for `apps/api` (`api.cryosleep.dev`), `apps/tcp` (`tcp.cryosleep.dev`) and `apps/web` (`cryosleep.dev`). It hashes each worker's bundle (`wrangler deploy --dry-run`), its parsed `wrangler.jsonc` and, for the web, `dist/`; it runs `wrangler deploy` only when the hash differs from the `--tag` of the live version. It applies D1 migrations only when `apps/api/migrations` holds a file missing from the remote `d1_migrations` table. Running the workflow by hand (`workflow_dispatch`) deploys every worker. `bun deploy.ts --dry-run` prints what a deploy would do, with what your machine builds. A change to a worker secret does not change the hash: `wrangler secret put` deploys it. `mise.toml` pins bun, Node and tidy for CI, and `mise.lock` holds their checksums: after a pin change, run `mise lock --platform linux-x64,macos-arm64`.

The GitHub repo holds `CLOUDFLARE_API_TOKEN` (a user token, "cryosleep GitHub Actions": Workers Scripts Write and D1 Write on the account, Workers Routes Write on the `cryosleep.dev` zone), `CLOUDFLARE_ACCOUNT_ID`, and the variable `TURNSTILE_SITE` (the widget's public site key). Agents cannot delete Cloudflare tokens: reuse this one rather than make another.

Made once, already in place: the D1 database `cryosleep`, the R2 buckets `cryosleep-pods` and `cryosleep-distros` (with `distros.json`, `alpine.erofs` and `debian.erofs` under each kept unkernel version), and the Turnstile widget `cryosleep`.

Worker secrets, set with `bunx wrangler secret put NAME` in the app's folder, not by CI:

- API: `TOKEN_SECRET`, `TURNSTILE_SECRET`, `GITHUB_CLIENT_SECRET`, `GITHUB_APP_KEY`, `GITHUB_WEBHOOK_SECRET`, and optionally `TURN_KEY_ID` and `TURN_KEY_TOKEN`.
- TCP: the same `TOKEN_SECRET` as the API.

Sign-in uses the GitHub App "cryosleep.dev" (https://github.com/apps/cryosleep-dev, owned by lukeed; "cryosleep" is a GitHub account's name). Its client id and app id are in `apps/api/wrangler.jsonc`; the API holds `GITHUB_CLIENT_SECRET`, `GITHUB_APP_KEY` (its private key) and `GITHUB_WEBHOOK_SECRET` as secrets. It asks for metadata and contents read, pull requests and checks write, and the `pull_request` event; its webhook (`https://api.cryosleep.dev/github/webhook`) is off until that endpoint exists. Device flow, the logo (`apps/web/public/brand/app-icon.png`) and the badge color are set in the app's settings page: GitHub has no API for them. A lost private key is replaced by generating a new one there.

The web worker serves `/distros/*` and `/demos/*` from R2, which answers Range requests (unkernel reads images in ranges; static assets answer 200 with the whole file). A new unkernel pin needs its release's index and both images uploaded to `cryosleep-distros`: `bunx wrangler r2 object put cryosleep-distros/<version>/<file> --file <path> --remote`, for `distros.json` (add `--content-type application/json`), `alpine.erofs` and `debian.erofs`.
