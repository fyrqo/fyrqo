---
"fyrqo": patch
---

Rust functions keep answering on Cloudflare and Vercel's Edge runtime, where the TypeScript server runs them as WebAssembly. A panic ends the call it happened in and no other one: the next call gets a new module. The error names the function, the place and the reason, where the log had `RuntimeError: unreachable`. Crates that use JavaScript work there, such as `chrono` with `Utc::now()` or `fyrqo-worker` with `bindings!()`. Before, the build finished and then every Rust function answered 500. `ctx.platform.now_ms()` is the time, not 0. The guide lists [what a function has there](https://www.fyrqo.com/docs/rust-backend#as-webassembly).

Changes (Rust): for the TypeScript runtime on these hosts, the build of a crate that uses JavaScript needs `wasm-bindgen-cli`, as the Rust Worker does. It names the version to install. When the crate imports something that is not JavaScript (C code, an operating system), the build stops and names that. A function that waits for a timer, a request or a store (`ctx.platform.sleep(…).await`) fails with an error, where it kept the Worker busy until the host ended the request.
