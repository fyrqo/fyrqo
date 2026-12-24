---
"fyrqo": patch
---

Changes (Rust): two rare addresses are the same on the Rust server as on the TypeScript ones. `ctx.url.href` of `/search?` keeps its question mark, and `/./guide.pdf` or `/files/%2E/guide.pdf` finds the file `guide.pdf`, as it already found a page.
