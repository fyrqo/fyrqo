---
"fyrqo": patch
---

`rust:` functions build in the official Rust image for Alpine. The build of the addon failed there, because Rust puts musl's C library into everything it makes, which a library that Node loads can't have.
