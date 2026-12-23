---
'fyrqo': patch
---

On the Rust runtime, the headers and cookies a `before` hook sets on `ctx` now go out also when the hook answers
itself, as on the TypeScript runtime. Until now they were lost: a 401 went out without its `WWW-Authenticate`, from
which the typed client learns what to send. A header the answer sets itself wins.

If your app runs on the Rust runtime, look at the hooks that set a header or a cookie and then answer: the visitor now
gets it.
