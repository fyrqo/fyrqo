---
"fyrqo": patch
---

On the Rust server a header that cannot be sent is an error, as it is on the TypeScript server. Until now the answer went out without it and the log said nothing: a download named `日本.html` lost its `Content-Disposition`. This is so for `ctx.setHeader()`, for `headers.set()` in a hook, for the `headers` of `json()` and `new Response()`, and for the path of a cookie. The log names the header and the character. `ctx.set_header()` in a Rust function logs it too, and the new `ctx.try_set_header()` returns the error.

These now work the same on both servers:

- The Rust server sends `headers` that are pairs (`[['x-a', '1']]`), and letters like `ü` in the `headers` of `fyrqo.config.ts`, also in a policy with `cspNonce`.
- The TypeScript server keeps headers with such letters when a `before` or `after` hook of a Rust crate runs.
- `redirect('/日本')` escapes the address on the TypeScript server too, where it was a 500.
- An answer with a status that has no body (204, 205, 304) goes out without one on the Rust server too, and `domain: ''` of a cookie is no domain there.

Changes (Requests): on the TypeScript server `ctx.setHeader('set-cookie', …)` adds a cookie, as on the Rust server. Until now it took away every cookie set before it. So all cookies that a `before` hook of a Rust crate sets go out, where only the last one did.

Changes (Rust): on the Rust server `ctx.setHeader('x-title', '日本')` throws a `TypeError`, and `new Response(text, { status: 0 })` throws a `RangeError`, where it answered 200. Without a `catch` the request ends with a 500.

**What to do:** escape text that a visitor chose, such as a file name: `` `attachment; filename*=UTF-8''${encodeURIComponent(name)}` ``.

Changes (Build): a build stops at a header in the `headers`, `rules` or `security` of `fyrqo.config.ts` that cannot be sent, such as a policy with a line break in it. The TypeScript server answered every request with a 500 then, and the Rust server left the header out without a word.

**What to do:** write the value on one line.
