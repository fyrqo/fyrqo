---
"fyrqo": minor
---

A Rust server calls the functions of `.duo` files itself, in the program beside it, where Duoryn has a native form (`linux-x64`). An app whose other code compiles to Rust needs no Bun on the server for them any more. In `catch`, `failed` of a `DuorynError` compiles too. In an app's own crates, `Error::failed()` says the same. The server and the JavaScript beside it share the limit of `duoryn.processes`, and each process of them has at least one.

Changes (Rust): on `linux-x64`, a Rust server has one file `fyrqo-duoryn` next to it in place of WebAssembly in the JavaScript beside it, and starts one process of it with itself. If that file is missing or is not made for the system, the server does not start, and says why.

**What to do:** copy the output folder with its file permissions, because the server has to start that file. The server needs a temporary folder that it can write to.
