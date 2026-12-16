---
'fyrqo': patch
---

`fyrqo preview` of a static build no longer compresses when the app sets `server.compression: false`. Unset, it still compresses as a static host does; settings you give are used as given.
