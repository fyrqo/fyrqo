---
"fyrqo": patch
---

`fyrqo dev` on Bun 1.4 leaves out the modules of a package that your app does not use, when the package's `sideEffects` allows it, as `fyrqo build` does. Until now it ran them.
