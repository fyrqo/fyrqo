---
"fyrqo": patch
---

Changes (Languages): the functions of `.duo` files are compiled into a Rust server, a Rust Worker and a Tauri app with Duoryn 0.21 too.

Its libraries have a new form, which Fyrqo did not know: a Rust server ran the functions in a program beside it, and the builds for a Rust Worker and for Tauri stopped. Everything else works with 0.20 and 0.21 alike.
