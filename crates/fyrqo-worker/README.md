# fyrqo-worker

Runs a [Fyrqo](https://www.fyrqo.com) app as a Cloudflare Rust Worker: the same Rust that
`fyrqo build --runtime rust` generates for the native server, compiled to Wasm. Pages render in
Rust; no JavaScript renders anything.

You don't use this crate directly. With `adapter-cloudflare` and `backend: { runtime: 'rust' }`,
`fyrqo build` generates a small crate around it, builds it for `wasm32-unknown-unknown`, runs
`wasm-bindgen`, and writes `_worker.js/index.js` + `_worker.js/index.wasm` next to the static files.

- `ctx.kv` → Workers KV: `data: { kv: { driver: 'cloudflare-kv', binding: 'KV' } }`
- `ctx.db` → D1: `data: { db: { driver: 'd1', binding: 'DB' } }`
- `FYRQO_ROUTES_INCLUDE` / `FYRQO_ROUTES_EXCLUDE` (vars, comma-separated paths) narrow the routes the build serves.
- Realtime channels work over SSE + POST within one isolate; WebSockets on Workers need
  Durable Objects, which this crate does not provide yet.

Needs `wasm-bindgen-cli` at the version the build locks (`fyrqo build` tells you which).
