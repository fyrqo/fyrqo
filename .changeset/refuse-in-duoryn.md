---
'fyrqo': patch
---

`backend: { javascript: 'refuse' }` works with `--runtime duoryn` too: the build stops when a route or a part of one would be left to the JavaScript, and names each with its reason. Until now only a Rust server kept to the option, and a build for Duoryn went on without a word. The guide says what the author of a package with a Duoryn form has to know about calls at the same time.

Changes (Build): `fyrqo build --runtime duoryn` stops in an app with `javascript: 'refuse'` when some of its code stays JavaScript.
