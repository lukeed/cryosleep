---
title: blackbox
summary: Share a frozen machine as a link. Whoever opens it gets the machine exactly as you left it, and the server never sees inside.
group: Packages
order: 2
---

```sh
npm install @cryosleep/blackbox
```

blackbox uploads a sealed [pod](/docs/pod/) to the cryosleep API and gives you a link like `https://cryosleep.dev/b/<id>#<key>`. The key rides in the fragment, after the `#`. Browsers never send the fragment to a server, so the API stores bytes that it can't open.

A bug report becomes a link, not a list of steps: the person who opens it gets the failing machine, with its files, its running programs, and its terminal.

<a class="demo-link" href="/d/blackbox"><span class="badge">demo</span><span>A bug someone froze, with the failing test in the terminal.&nbsp;→</span></a>

## Share

```ts
import * as blackbox from "@cryosleep/blackbox";
import * as shuttle from "@cryosleep/shuttle";

let frozen = await shuttle.suspend(vm, { keep: true });
let { url, expires } = await blackbox.share(frozen, { token });
```

An upload needs a signed-in `token`, or a `turnstile` response for an anonymous one. A pod from a signed-in user lives 30 days; an anonymous pod lives one day. `expires` says when it melts.

## Open

```ts
let opened = await blackbox.open(url);
let vm = await shuttle.resume(opened);
```

A download that breaks off picks up where it stopped.

## API

### blackbox.share(pod, options?)

Seals and uploads a pod. Returns `{ id, key, url, expires, size }`.

### blackbox.upload(data, key, public, options?)

Uploads a pod you already sealed with `pod.seal`.

### blackbox.open(link, options?)

Downloads and opens the pod of a link.

### blackbox.load(url, key, options?)

Downloads a sealed pod from any URL, and opens it with `key`. Use it for pods you serve yourself.

### blackbox.info(id, options?)

What the server knows about a pod: its size, when it was frozen, when it melts, and its public description.

### blackbox.parse(link)

The `{ id, key }` in a link, or `undefined` when it is not a blackbox link.

### blackbox.remove(id, options)

Deletes a pod that you own. Needs your `token`.

### Options

| Option        | Type                              |                                                      |
| ------------- | --------------------------------- | ---------------------------------------------------- |
| `api`         | `string`                          | The API. Default `https://api.cryosleep.dev`.        |
| `web`         | `string`                          | Where links open. Default `https://cryosleep.dev`.   |
| `token`       | `string \| () => Promise<string>` | A user access token, or a GitHub Actions OIDC token. |
| `turnstile`   | `string`                          | A Turnstile response, for an anonymous upload.       |
| `concurrency` | `number`                          | Parts uploaded at once. Default `3`.                 |
| `progress`    | `(done, total) => void`           | Called as bytes go up or come down.                  |
| `fetch`       | `typeof fetch`                    | The `fetch` to use.                                  |
