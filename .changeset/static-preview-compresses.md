---
'fyrqo': patch
---

`fyrqo preview` of a static build compresses its files, as every static host does, using `server.compression`'s settings when you give some. It said it did, but `server.compression` is off by default (it's the setting of `fyrqo serve`), so a local Lighthouse run measured every file uncompressed.
