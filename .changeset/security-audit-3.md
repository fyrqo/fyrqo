---
'fyrqo': patch
---

More fixes from the security review, in the TS and Rust runtimes alike:

- A malformed escape in the path (`/blog/%E0`) is the app's 400 page, as in Rust, not a 500 without the security headers; the last-resort 500 page gets the header rules too.
- Headers a hook sets with `ctx.setHeader` (a rotated session cookie…) now reach endpoint responses, not only pages.
- Realtime on Cloudflare: `ctx.locals` with text outside ASCII (`{ user: '李雷' }`) no longer fails the channel with a 500.
- Rust: `multipart/form-data` bodies are read as forms (text fields), as in TS, so a `route()` with a body schema accepts them.
- Rust: a Range end past u64 is clamped as in TS (it was a 416), and an `If-Modified-Since` with out-of-range parts no longer overflows.
- The hosts `revalidatePath` remembers for cache stores without `keys()` are bounded (the latest 256), so clients sending many `Host` values can't grow the server's memory.
