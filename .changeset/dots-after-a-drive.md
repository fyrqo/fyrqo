---
'fyrqo': patch
---

The Rust server resolves `..` after a path segment such as `a:` in an address that also has a character the URL parser rewrites, as the JavaScript server does: `/files/a:\..` is `/files/`. It kept the segment, so the path that the app saw, or was redirected to, had it at its end.
