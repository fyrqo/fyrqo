---
'fyrqo': patch
---

An app with `app.session` and no session keys in production no longer makes an error on every request: its keys
are read once, and the requests that don't use the session cost what they did without one (under load, a fifth
less memory). The Rust runtime no longer copies the page's head scripts and island loader on every render when
there is no CSP nonce; the loader is made once.
