---
'fyrqo': minor
---

Changes (Languages): Duoryn runs natively on Linux servers with ARM64, with glibc and with musl (Alpine). `--runtime duoryn` makes a server there, and with the TypeScript runtime the functions of `.duo` files run as a program beside it, where they were WebAssembly. A build on another machine makes it too: `fyrqo build --system linux-arm64`.

**What to do:** build such an app with Duoryn 0.21.0 or newer. An older one stops the build for ARM64 and says so; for x86-64 nothing changes.
