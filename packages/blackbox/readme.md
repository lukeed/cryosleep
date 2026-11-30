# @cryosleep/blackbox

> Send a bug as a link, not as steps.

blackbox uploads a sealed [pod](https://cryosleep.dev/docs/pod/) and hands you a link: `https://cryosleep.dev/b/<id>#<key>`. Whoever opens it gets the machine _exactly_ as you left it: the files, the running programs, the terminal with the failing test still on screen.

The key lives in the link's `#fragment`, which browsers never send anywhere. So the server only ever stores ciphertext it can't read &mdash; it's a dumb (and happy) locker.

- One call to share, one call to open
- Multipart uploads, with downloads that pick up where they broke off
- Load pods from _any_ URL, not just the cryosleep API
- Signed-in pods last 30 days; anonymous ones last a day

## Install

```
$ npm install --save @cryosleep/blackbox
```

## Usage

```js
import * as blackbox from "@cryosleep/blackbox";
import * as shuttle from "@cryosleep/shuttle";

let frozen = await shuttle.suspend(vm, { keep: true });
let { url } = await blackbox.share(frozen, { token });
// https://cryosleep.dev/b/…#AGE-SECRET-KEY-1…

// on their end
let opened = await blackbox.open(url);
let theirs = await shuttle.resume(opened);
```

Without a `token` you get 5 free uploads a day, no sign-in needed. Errors carry a `code` (`check`, `limit`, `size`) and `details` like when the limit resets.

## API

`share`, `upload`, `open`, `load`, `info`, `parse`, and `remove` &mdash; all at **[cryosleep.dev/docs/blackbox](https://cryosleep.dev/docs/blackbox/)**.

Or [open a bug someone sent](https://cryosleep.dev/d/blackbox) and fix it yourself.

## License

MIT © [Luke Edwards](https://lukeed.com)
