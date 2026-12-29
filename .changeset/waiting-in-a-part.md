---
"fyrqo": patch
---

Two faults with objects and packages in compiled servers:

- Rust: code that stays JavaScript may wait inside of a chain, `(await users.get(id))?.name`. The build stopped with "`await` can only be used inside an `async` function".
- Duoryn: a method of a package's object may be called `put`, `all`, `run` or `head`. What it gives was taken for a result of Cloudflare's R2 and D1, so a route that read a field of it stayed JavaScript.
