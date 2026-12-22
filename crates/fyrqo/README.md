# fyrqo

The Rust runtime of [Fyrqo](https://www.fyrqo.com): routing, loaders, actions, API routes, hooks,
error pages, server rendering with streaming, islands, ISR, realtime channels, `ctx.kv` /
`ctx.db` and request validation, with the same behaviour and the same HTML as the TypeScript
runtime, and no JavaScript engine.

Most apps never write against this crate directly: `fyrqo build --runtime rust` compiles a
TypeScript app into a crate that uses it. It also works on its own, for an API in Rust:

```rust
use fyrqo::{App, Method, json};

let app = App::builder()
    .api(Method::GET, "/api/hello", |ctx| async move {
        Ok(json(&serde_json::json!({ "hello": ctx.query("name") })))
    })
    .build()?;
// Host it with fyrqo-server (native) or fyrqo-worker (Cloudflare).
```

`fyrqo` has no async runtime of its own and compiles to `wasm32-unknown-unknown`.
`#[fyrqo::export]` (from `fyrqo-macros`) makes a function callable from TypeScript.
Use `#[fyrqo::api(GET, "/items/[id]")]` on a public function in a Fyrqo app to
publish a [validated JSON endpoint](https://www.fyrqo.com/docs/rust-backend#rust-first-endpoints)
through the app's existing router.

MSRV: 1.89. License: MIT.
