# cryosleep

Running Linux machines (unkernel, in the browser or Node) that freeze into encrypted pods, move, and share. Packages live in `packages/`, the Cloudflare Workers in `apps/`.

## Verify

Before every commit:

1. `bun fmt --check` passes.
2. Type checks pass: `bun check`, `bun check -p apps/api`, `bun check -p apps/tcp`, `bun check -p apps/web`, `bun check -p apps/web/tsconfig.worker.json`.
3. `bun run build` passes.
4. `bun test` passes. It boots real VMs, runs the API in Miniflare, and drives headless Chromium (`bunx playwright install chromium` once). About a minute.

Done when every command exits 0. Run each one on its own, or with `set -o pipefail`: piping a check into `tail` hides its exit code.

## Tests

- Each test file sets `setDefaultTimeout` at its top. A default set from a shared helper module does not survive bun's per-file reset, and a timed-out test tears down the shared Miniflare process for the tests after it.
- `apps/api/src/testing.ts` runs the API worker in Miniflare with fresh D1, R2 and Durable Objects. Its `outbound` function answers the worker's own fetches (GitHub, Turnstile, the OIDC key set).
- Wait for a booted guest (`await vm.exec("true")`) before `snapshot()`; a snapshot during boot can hang.

## unkernel

Pinned to an exact version everywhere: it publishes daily, and a pod restores only on the kernel build that made it. To upgrade, change every pin together, then run Verify.

## Solid 2

The web app is Solid 2.0. `onSettled` returns its cleanup function (`onCleanup` inside it throws). After a signal change that must render before the next line runs, call `flush()`.

## Local development

- API: `bunx wrangler dev --ip 127.0.0.1 --port 8799 --var WEB_ORIGIN:http://127.0.0.1:5173 --var API_ORIGIN:http://127.0.0.1:8799` in `apps/api`, after `bunx wrangler d1 migrations apply cryosleep --local`. `.dev.vars` holds `TOKEN_SECRET`, `TURNSTILE_SECRET` (Cloudflare's test secret `1x0000000000000000000000000000000AA`) and `GITHUB_CLIENT_SECRET`.
- TCP: `bunx wrangler dev --ip 127.0.0.1 --port 8798 --var LOCAL_DEV:1 --var API_ORIGIN:http://127.0.0.1:8799 --persist-to ../api/.wrangler/state` in `apps/tcp`, so it shares the API's local D1. Its `.dev.vars` holds the same `TOKEN_SECRET` as the API's. With `LOCAL_DEV`, a guest reaches your machine's `127.0.0.1` at `10.0.2.2`.
- Web: `bun run --cwd apps/web assets` once, then `VITE_API=http://127.0.0.1:8799 VITE_TCP=ws://127.0.0.1:8798/ bunx vite --host 127.0.0.1` in `apps/web`. Machines get a network only when you are signed in when they boot.
- Use `127.0.0.1`, not `localhost`: wrangler can bind one address family and the browser try the other.

## Deploy

Not yet deployed. Wrangler is signed in to the "Luke Edwards" account, which has no cryosleep Workers yet. It needs, once:

The owner does these:

- Add the `cryosleep.dev` zone to the Cloudflare account.
- Create a GitHub OAuth app with device flow enabled, callback `https://api.cryosleep.dev/auth/github/callback`. Its client id goes in `GITHUB_CLIENT_ID` in `apps/api/wrangler.jsonc`; its secret is the API's `GITHUB_CLIENT_SECRET`.
- Create a Turnstile widget for `cryosleep.dev`, in the dashboard or after `bunx wrangler login` refreshes the token (it lacks `challenge-widgets.write`). The site key is `VITE_TURNSTILE_SITE` for the web build; the secret is the API's `TURNSTILE_SECRET`.
- Optionally, a Cloudflare Realtime TURN key: the API's `TURN_KEY_ID` and `TURN_KEY_TOKEN`.

An agent can do these, once the owner says go:

- D1 database `cryosleep`: put its id in `apps/api/wrangler.jsonc` and `apps/tcp/wrangler.jsonc`, then `bunx wrangler d1 migrations apply cryosleep --remote` in `apps/api`.
- R2 buckets `cryosleep-pods` and `cryosleep-distros`; upload `debian.erofs` from the unkernel release to the second.
- A random `TOKEN_SECRET`, set on both the API and the TCP worker.
- The API's other secrets from the owner's steps above.
- Deploy `apps/api` (`api.cryosleep.dev`), `apps/tcp` (`tcp.cryosleep.dev`) and `apps/web` (`cryosleep.dev`, `bun run build` first).
