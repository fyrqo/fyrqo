---
"fyrqo": patch
---

Changes (Rust): two rare addresses are the same on the Rust server as on the TypeScript ones. `ctx.url.href` of `/search?` keeps its question mark, and `/./guide.pdf` or `/files/%2E/guide.pdf` finds the file `guide.pdf`, as it already found a page.

**What to do:** if Rust code of yours writes a `fyrqo::Url { … }` out, call `fyrqo::Url::new("https", "example.com", "/search?q=1")` instead: it has one more field, which is private.
