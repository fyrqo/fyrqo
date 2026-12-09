---
title: Rust backend
description: Compile your TypeScript server code to native Rust, call Rust crates from TS, and what "portable TS" allows.
section: Deploy
order: 3
---

# Rust backend

`fyrqo build --runtime rust` turns the server side of your app into Rust and builds it with cargo. You need [Rust](https://rustup.rs) installed; nothing else changes in your code.

```bash
fyrqo build --runtime rust
./dist/server/app --port 8080          # --mode api for API only
```

Pages marked `prerender` are rendered by the binary at build time. The binary serves static files, compression, health checks, graceful shutdown and the rest of the [server options](/docs/config), like the TS server.

## Portable TS

The compiler translates the TypeScript you'd write in loaders, endpoints and components anyway:

- `const`/`let`, `if`, `for…of`, `switch`, `try`/`catch`/`finally`, `throw error(…)`, `async`/`await`
- objects, arrays, destructuring, spread, template literals, optional chaining, `??`
- array callbacks: `map`, `filter`, `find`, `findIndex`, `some`, `every`, `reduce`, `flatMap`
- strings: `slice`, `includes`, `indexOf`, `split`, `trim`, `replaceAll`, `startsWith`, `endsWith`, `padStart`, `padEnd`, `repeat`, `toUpperCase`, `toLowerCase`; numbers: `toFixed`, `Math.round`/`floor`/…, `parseInt`, `parseFloat`
- JSX, components, `For`, `Show`, `Suspense`, `Await`, `ErrorBoundary`, `defer`
- `ctx.params`, `ctx.url`, `ctx.request.json()`, cookies, headers, `ctx.kv`, `ctx.db`, `fetch`
- `fyrqo/fmt` (`date`, `number`, `plural`, `bytes`) and `route()` from `fyrqo/openapi`

Anything else is a compile error with a code frame and a way out:

```text
src/routes/+page.tsx:4:10: Date arithmetic is not portable: use `fyrqo/fmt` helpers, or compute it in a `rust:` function.
>    4 |   return Date.now() - created
       |          ^
```

Islands (browser code) are never restricted.

## Calling Rust from TS

Put Rust in a crate under `server/` (`backend.crate`) and mark functions with `#[fyrqo::export]`:

```rust title="server/src/lib.rs"
#[fyrqo::export]
pub fn slugify(title: &str) -> String { /* any crate you like */ }

#[fyrqo::export]
pub async fn stats(text: String) -> Result<Stats, String> { /* Err becomes a thrown error */ }
```

```ts title="src/routes/api/slug/+server.ts"
import { slugify } from 'rust:basic_server'
export const GET = async (ctx) => json({ slug: await slugify(ctx.url.searchParams.get('t') ?? '') })
```

Types for `rust:` imports are generated (`fyrqo sync` writes `.fyrqo/types/rust.d.ts`). The same call runs as:

| Where | How |
| --- | --- |
| `fyrqo dev`, TS runtime on Bun/Node/Deno | a Node-API addon, rebuilt when `.rs` files change |
| TS runtime on Cloudflare/Vercel Edge | a Wasm build of the crate |
| Rust runtime | a direct function call |

**Platform access.** An export may take `ctx: &fyrqo::Ctx` first; it is not an argument from TS. It carries the platform of the current request (not the request itself: pass what you need as arguments), so on the Rust runtime on Cloudflare a function reaches the Worker's bindings:

```rust title="server/src/lib.rs"
#[cfg(target_arch = "wasm32")]
fyrqo_worker::bindings!(); // typed accessors from wrangler.jsonc, written by fyrqo sync

#[fyrqo::export]
pub async fn visits(ctx: &fyrqo::Ctx, page: String) -> Result<u32, String> {
    #[cfg(target_arch = "wasm32")]
    {
        use fyrqo_worker::CloudflarePlatform;
        if let Some(env) = ctx.platform.cloudflare() {
            let kv = Bindings(env).kv().map_err(|e| e.to_string())?;
            // …
        }
    }
    Ok(0)
}
```

`fyrqo_worker::bindings!()` includes `.fyrqo/rust/bindings.rs` (one method per binding, typed by kind; your crate is never edited), and needs `fyrqo-worker` as a `wasm32` dependency of the crate. `ctx.platform.cloudflare()` is `None` everywhere else, including the TS runtime's addon and Wasm builds, where `ctx` has no host bindings.

`fyrqo add crate:argon2` adds a crate (creating `server/` if needed). For an npm package on the server of a portable app, `fyrqo add` suggests a Rust equivalent, and `runtime({ ts, rust })` pairs the two per function.

## Build options

`rust.jobs` (default: half the CPU cores) keeps memory low; `rust.targetDir` shares compiled crates between projects. See [Configuration](/docs/config).
