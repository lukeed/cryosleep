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

The person who opens a bug report link gets the failing machine, with its files, its running programs, and its terminal.

<a class="demo-link" href="/d/blackbox"><span class="badge">demo</span><span>A bug someone froze, with the failing test in the terminal.&nbsp;→</span></a>

## Share

```ts
import * as blackbox from "@cryosleep/blackbox";
import * as shuttle from "@cryosleep/shuttle";

let frozen = await shuttle.suspend(vm, { keep: true });
let { url, expires } = await blackbox.share(frozen, { token });
```

Signed in with a `token`, you can upload 50 pods a day of up to 256 MB, and each lives 30 days. Without one, each address gets 5 uploads a day with no human check, then 5 more after one (a `turnstile` response); those pods hold up to 25 MB and live one day. `expires` says when a pod melts.

## Errors

A refused request rejects with an `ApiError`: the API's sentence as its `message`, the HTTP `status`, and a `code` with `details` to act on:

| `code`  | Status | Means                                                          | `details`                                                                |
| ------- | ------ | -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `check` | 428    | Today's free uploads are used up; send a `turnstile` response. |                                                                          |
| `limit` | 429    | A daily limit is reached.                                      | `limit`, `resets` (an ISO time), `signIn` (whether signing in raises it) |
| `size`  | 413    | The pod is larger than the plan allows.                        | `limit` in bytes, `signIn`                                               |

```ts
try {
	await blackbox.share(frozen);
} catch (err) {
	if (err.code === "limit")
		console.log(`${err.message} Again after ${err.details.resets}.`);
}
```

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
