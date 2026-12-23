---
"fyrqo": patch
---

Apps that build at the same time each take their own Rust module. All projects share one cargo folder (`rust.targetDir`), and the addon, the Wasm module and the Rust Worker had the same file name there for every project. With `fyrqo build --all --parallel=2`, or with two checkouts on one machine, an app could be shipped with the Rust functions of another one. The files now have a name of their own for each app, as the server binary has.
