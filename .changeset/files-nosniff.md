---
'fyrqo': patch
---

A browser keeps to the `Content-Type` that you give a file in `file()` from `fyrqo/openapi`, on both runtimes, and does not guess another one from its bytes. A value your response sets stays.

Changes (API): what the file() helper of fyrqo/openapi sends carries `X-Content-Type-Options: nosniff`.

**What to do:** give each file its real type. A script or stylesheet sent as `text/plain` does not load any more.

The storage guide's upload sample checks who writes, takes a list of picture types and sends them with `nosniff`. A new section, "Files from visitors", says how to serve any other type. If you copied the older sample, take over these checks.
