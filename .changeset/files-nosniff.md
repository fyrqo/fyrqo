---
'fyrqo': patch
---

`file()` from `fyrqo/openapi` sends `X-Content-Type-Options: nosniff` on both runtimes: a browser keeps to the `Content-Type` you give a file and does not guess another one from its bytes. Give each file its real type. A script or stylesheet sent as `text/plain` does not load any more. A value your response sets stays.

The storage guide's upload sample checks who writes, takes a list of picture types and sends them with `nosniff`. A new section, "Files from visitors", says how to serve any other type. If you copied the older sample, take over these checks.
