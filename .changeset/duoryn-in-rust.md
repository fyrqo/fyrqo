---
'fyrqo': minor
---

Functions of `.duo` files are compiled into a Rust server. Until now the server started a second program for them and called it over a local socket. The build writes them as Rust source and compiles it with the rest: one program, and nothing beside it. They also run where there was no way before: in a Rust Worker on Cloudflare, and in a Tauri app with its server code in Rust. The source does not depend on the system, so a Rust server on macOS, Windows or ARM has them in it too; it was tried on Linux with x86-64.

A short call takes 0.0006 ms in place of 0.006 ms, and a long calculation is about a tenth faster. A call with many records takes longer than in the program: 0.16 ms for 1,000 in place of 0.09 ms. The [guide](https://www.fyrqo.com/docs/duoryn#when-it-is-worth-it) has the table. A function that ends with a mistake, never ends or calls itself without an end fails alone, and other requests go on. Functions that need files, a network connection or an environment variable keep the program.

Nothing in the app has to change. The build prints `compiled into the server` for each file that is.
