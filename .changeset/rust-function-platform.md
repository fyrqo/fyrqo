---
"fyrqo": patch
---

`ctx.platform` in a Rust function is the same where the TypeScript runtime calls it (Bun, Node and Deno, and `fyrqo dev`) as on the Rust server.

Changes (Rust): `ctx.platform.sleep(ms).await` in a Rust function that TypeScript calls ends after that time. It never ended, and so the request got no answer.

Changes (Rust): `ctx.platform.env(name)` in a Rust function that TypeScript calls has the variables of `process.env`, those of a `.env` file too. It was always `None`.

Changes (Rust): work that a Rust function hands to `ctx.platform.wait_until` runs after the answer when TypeScript called it, and a server that is told to stop finishes it first. It was dropped without a word.

Changes (Rust): where the Rust functions run as WebAssembly (Cloudflare, Vercel's Edge runtime), work handed to `ctx.platform.wait_until` is done before the call ends. If it waits for a timer, a request or a store, the call fails and says so, as a function that waits itself does. It was dropped too.

When the server cannot load the file with the Rust functions, for example because it was built for another system, the error says why. It said that the file was missing.
