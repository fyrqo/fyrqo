---
title: Runtimes
description: The same app on the TypeScript runtime or compiled to native Rust, as a full app or API only. Pick per build, switch with one flag.
section: Deploy
order: 2
---

# Runtimes

Fyrqo has two backends that never mix in one request path. Each serves pages and endpoints alike, every render mode, and whichever routes [`backend.routes`](/docs/api-mode) lists:

| Backend | Where it runs |
| --- | --- |
| **`runtime: 'ts'`** | Bun, Node, Deno, Cloudflare, Vercel, Netlify, Lambda |
| **`runtime: 'rust'`** | native binary, Cloudflare Rust Worker, inside a Tauri app |

Both runtimes serve the same HTML byte for byte (checked in CI), with the same options and defaults.

- **You write TypeScript either way.** `fyrqo dev` always runs your TS on Bun, with instant reloads.
- **The build picks the runtime.** `fyrqo build --runtime rust` compiles pages, layouts, loaders, actions, endpoints, hooks and channels into one Rust crate. Nothing runs in a JS engine on the server; islands stay JavaScript in the browser.
- **The deploy can narrow the routes.** `--include /api` or `FYRQO_ROUTES_INCLUDE=/api` serves only the API from the same build ([Serving some routes](/docs/api-mode)).

```ts title="fyrqo.config.ts"
export default defineConfig({
  backend: { runtime: 'rust' },
})
```

## Choosing

| Pick | When |
| --- | --- |
| `ts` | You want any npm package on the server, or the widest choice of hosts |
| `rust` | You want lower latency and memory, one binary to ship, an offline desktop/mobile app, or a Rust codebase to grow into |

Switching later is one flag, because of **portable TS** (on by default): `fyrqo dev` checks your server code against what the Rust build can translate, as you type, and shows anything that wouldn't in the error overlay. Set `portable: false` for a TS-only app; `--runtime rust` then lists the files that block it. See [Rust backend](/docs/rust-backend).

## Hosts

| Adapter | `ts` | `rust` |
| --- | --- | --- |
| `fyrqo/adapters/rust` (Docker, VPS, Fly…) | — | one native binary + Dockerfile |
| `fyrqo/adapters/cloudflare` | JS Worker | Rust Worker (Wasm) |
| `fyrqo/adapters/static` | yes | yes (pages rendered by the binary) |
| `fyrqo/tauri` | static pages | the whole app, in-process |
| Bun, Node, Deno, Vercel, Netlify, AWS Lambda | yes | — (a clear error) |
