---
'fyrqo': patch
---

The Rust server answers a `route()` or page-action body over `bodyLimit` that has no `Content-Length` with the 413, as
the TS server does, instead of reading it as a missing body (a 400). A client that leaves while the first request
waits for `onStart` (hosts that start on first request) gets a 499 and the app runs nothing for it.
