---
"fyrqo": patch
---

On the Rust server a header that cannot be sent is an error, as it is on the TypeScript server. Until now the answer went out without it and the log said nothing: a download named `日本.html` lost its `Content-Disposition`. This is so for `ctx.setHeader()`, for `headers.set()` in a hook, for the `headers` of `json()` and `new Response()`, and for the path of a cookie. The log names the header and the character. `ctx.set_header()` in a Rust function logs it too, and the new `ctx.try_set_header()` returns the error.

These now work the same on both servers:

- The Rust server sends `headers` that are pairs (`[['x-a', '1']]`), and letters like `ü` in the `headers` of `fyrqo.config.ts`.
- The TypeScript server keeps headers with such letters when a `before` or `after` hook of a Rust crate runs.
- `redirect('/日本')` escapes the address on the TypeScript server too, where it was a 500.

Changes (Rust): on the Rust server `ctx.setHeader('x-title', '日本')` throws a `TypeError`, and `new Response(text, { status: 0 })` throws a `RangeError`, where it answered 200. Without a `catch` the request ends with a 500.

**What to do:** escape text that a visitor chose, such as a file name: `` `attachment; filename*=UTF-8''${encodeURIComponent(name)}` ``.
