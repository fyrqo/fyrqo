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
./dist/server/app --port 8080          # --include /api serves the API alone
```

Pages marked `prerender` are rendered by the binary at build time, the `prerender = { entries }` of dynamic ones included (the build reads them the same way for both runtimes). The binary serves static files, compression, health checks, graceful shutdown and the rest of the [server options](/docs/config), like the TS server.

## Portable TS

The compiler translates the TypeScript you'd write in loaders, endpoints and components anyway:

- `const`/`let`, `if`, `for…of`, `switch` (with fall-through and `break`), `try`/`catch`/`finally`, `throw error(…)`, `async`/`await`
- objects, arrays, destructuring, spread, template literals, `??`, and optional chaining: a `?.` that finds `null` or `undefined` ends the whole chain with `undefined`, so in `city?.trim().toLowerCase() ?? 'all'` nothing after it runs, its arguments included. `?.()` stops the build: every function portable code can call exists
- iteration over arrays and strings: `for…of`, `[...value]` and `const [a, b] = value` read an array by item and a string by code point, as in JavaScript, and `xs.keys()`, `xs.values()` and `xs.entries()` work on arrays. Nothing else is iterable in compiled code: an object literal, `new Map()`, `new Set()`, `Array.from()`, `ctx.url.searchParams` or a `FormData` in one of those places stops the build, and a value that turns out not to be an array or a string when the code runs throws, as it does in JavaScript
- array callbacks: `map`, `filter`, `find`, `findIndex`, `some`, `every`, `reduce`, `flatMap`
- strings: `slice`, `includes`, `indexOf`, `split`, `trim`, `replaceAll`, `startsWith`, `endsWith`, `padStart`, `padEnd`, `repeat`, `toUpperCase`, `toLowerCase`; numbers: `toFixed`, `Math.round`/`floor`/…, `parseInt`, `parseFloat`
- `split('')` stops the build: it gives the UTF-16 units of the text, and an emoji (any character outside the Basic Multilingual Plane) is two of them, halves a Rust string can't hold. Split into characters with `[...text]`. A separator only known when the code runs that turns out empty throws where JavaScript would give such a half
- `new Date(value).toISOString()` and `new Date().toISOString()`. A number is milliseconds since the epoch. A string is read in the [ECMAScript date-time format](https://tc39.es/ecma262/#sec-date-time-string-format): `2026-12-12`, `2026-12`, `2026-12-12T09:45:30.000Z`, `2026-12-12T15:15:30+05:30`, years as `±YYYYYY` too. A date alone is UTC. A date-time without an offset (`2026-12-12T10:00`) is local time in JavaScript, and the Rust runtime does not know the server's time zone, so it throws there, as it does for text outside the format, which each JavaScript engine reads its own way; written as a literal, either one stops the build. An Invalid Date throws a RangeError on both runtimes. `new Date(year, month, …)` (local time again) stops the build
- with their optional arguments: `parseInt(s, radix)`, `split(sep, limit)`, `includes`/`indexOf`/`startsWith` from a position, `endsWith` up to one, `concat(a, b, …)`. An argument the Rust build can't pass on (`JSON.stringify(v, null, 2)`, `n.toString(16)`, a callback's `thisArg`) is a compile error, never ignored
- JSX, components, `For`, `Show`, `Suspense`, `Await`, `ErrorBoundary`, `defer`
- `ctx.params`, `ctx.search`, `ctx.url`, `ctx.request.json()`, `text()` and `formData()`, cookies, headers, `ctx.kv`, `ctx.db`, `href()`. `ctx.url.searchParams.get(name)` and `ctx.request.headers.get(name)` are `null` when the name is missing, as in JavaScript
- a posted form: `form.get(name)` is the first value of that name, a string, or a file for a file field of a `multipart/form-data` form. A file has `name`, `type`, `size` and `lastModified`, and its contents are read as text with `await file.text()`. Its bytes stay in the request body, which [`server.limits.bodyBytes`](/docs/config) bounds; `arrayBuffer()`, `bytes()`, `stream()` and `instanceof File` stop the build
- `fyrqo/fmt` (`date`, `number`, `plural`, `bytes`) and `route()` from `fyrqo/openapi`. `date` and `toTime` read a number, or text (trimmed) in one grammar on both runtimes: `YYYY-MM-DD`, optionally `T` or a space and `HH:mm`, `:ss` and a fraction, optionally `Z`, `±HH:mm` or `±HHmm`, in UTC unless an offset is given. Anything else is `Invalid Date`

Anything else is a compile error with a code frame and a way out:

```text
src/routes/+page.tsx:4:10: Date arithmetic is not portable: use `fyrqo/fmt` helpers, or compute it in a `rust:` function.
>    4 |   return Date.now() - created
       |          ^
```

Islands (browser code) are never restricted.

**Outbound HTTP.** `fetch()` in a loader, an action or an endpoint is not portable yet: the Rust runtime has no HTTP client of its own, so the build stops at the call. Two things work today:

- make the request in a [`rust:` function](#calling-rust-from-ts), with the HTTP crate you choose, and `await` it from the loader;
- or set `portable: false` in `fyrqo.config.ts`. The app then runs on the TS runtime only, where `fetch` is the platform's.

An island's `fetch` runs in the browser and is not affected.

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

## Exact types with `#[derive(fyrqo::Data)]`

Derive `fyrqo::Data` on the types your exports return, and their TypeScript type follows serde exactly: `rename`, `rename_all`, `tag`, `content`, `untagged`, `skip`, `default`, `skip_serializing_if` and `flatten` are read, and enums become unions.

```rust title="server/src/lib.rs"
#[derive(serde::Serialize, fyrqo::Data)]
#[serde(rename_all = "camelCase")]
pub struct Post { pub slug: String, pub published_at: Option<String>, pub blocks: Vec<Block> }

#[derive(serde::Serialize, fyrqo::Data)]
#[serde(tag = "kind")]
pub enum Block { Text { body: String }, Image { src: String } }

#[fyrqo::export]
pub async fn get_post(slug: String) -> Result<Post, String> { /* … */ }
```

```ts title=".fyrqo/types/rust.d.ts (generated)"
export type Post = { slug: string; publishedAt?: string | null; blocks: Block[] }
export type Block = { kind: "Text"; body: string } | { kind: "Image"; src: string }
```

A TS loader that returns `await get_post(slug)` then types `PageProps<'/blog/[slug]'>['data']` from Rust. `Post::ts()` and `Post::schema()` (JSON Schema) are also there at runtime. Fields must be `Data` too: std types, `Option`, `Vec`, maps, tuples, `Box`/`Arc` and `serde_json::Value` (`unknown`) are; generic types are not supported yet. `fyrqo sync` reads the same types from the source without compiling, and Fyrqo's tests keep the two identical. Structs without the derive keep the older approximate typing (`export interface`), which will be removed in a later minor.

## Typed routes in Rust

`fyrqo sync` also writes `.fyrqo/rust/routes.rs` when the app has a crate: one type per route id, with its params struct and `href`. Include it with `fyrqo::routes!()`:

```rust title="server/src/lib.rs"
fyrqo::routes!(); // mod routes { pub struct BlogSlug; pub struct BlogSlugParams { pub slug: String } … }

let link = routes::BlogSlug::href("hello-world"); // "/blog/hello-world"
```

An app built from Rust alone (`App::builder()`) registers handlers by route type, so a misspelled route is a compile error and params arrive as a struct:

```rust
App::builder()
    .page_loader::<routes::BlogSlug, _, _, _>(|ctx, params| async move { load_post(&params.slug).await })
    .endpoint::<routes::ApiUsersId, _, _>(Method::GET, |ctx, params| async move { Ok(json(&find(&params.id))) })
```

`page_loader` returns a `fyrqo::Data` type; `page_action` is the same for form posts.

`fyrqo::routes!()` and `fyrqo_worker::bindings!()` look for the nearest `.fyrqo` folder above the crate. If the app moves it ([`workDir`](/docs/project-structure#the-work-folder)), tell Cargo where it is. The Fyrqo CLI sets `FYRQO_WORK_DIR` for its own builds; this file sets it for `cargo check` and your editor:

```toml title=".cargo/config.toml"
[env]
FYRQO_WORK_DIR = { value = "node_modules/.fyrqo", relative = true }
```

## Build options

`rust.jobs` (default: half the CPU cores) keeps memory low; `rust.targetDir` shares compiled crates between projects. See [Configuration](/docs/config).
