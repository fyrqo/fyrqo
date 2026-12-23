---
"fyrqo": patch
---

Changes (Rust): when a loader of a page or its layouts fails, the Rust server answers at once, as the TypeScript server does. It waited for all of them, so a redirect in a layout's loader took as long as the slowest query of the page, and with two failures the servers could show different errors. A loader that is still at work then is dropped, as it is after a timeout.
