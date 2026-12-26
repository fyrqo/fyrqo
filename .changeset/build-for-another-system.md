---
"fyrqo": minor
---

Name the system the server runs on when the build runs on another one: `backend: { system: 'linux-arm64' }`, `system` of a named app, or `fyrqo build --system linux-arm64`. It decides how the Rust server, `rust:` functions and `.duo` files are built. Rust compiles for another system with the target, linker and C compiler that you have installed; without them the build says what is missing. An adapter can say the system of its host (`system`). Without the setting nothing changes. A build with `rust:` functions now prints a line that says how they run.
