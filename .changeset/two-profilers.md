---
'fyrqo': patch
---

Changes (Rust): with `profile({ heap: true, cpu: true })`, `/_fyrqo/profile?cpu` answers 501 on the Rust server, where the two profilers could stop each other and the server with them.

**What to do:** build with one of the two at a time.
