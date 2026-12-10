---
title: Roadmap
description: Where Fyrqo is going, from hosting and DX to PWAs, browser extensions, desktop and mobile apps.
section: Project
order: 1
---

# Roadmap

Fyrqo is a long-term project. Versions follow semver. Until 1.0, minor versions may change APIs, always with a changeset and migration notes. Big changes start as an RFC in the repository.

## 0.1: Foundation ✅

- Compiled signals, inferred islands, SSR, file routing, loaders, actions, endpoints
- CLI with dev server, size budgets and preview
- Adapters: Bun, Node, static, plus Cloudflare, Vercel, Netlify, Deno and AWS Lambda (each tested on its real runtime in CI: Node, Deno, workerd, Vercel Edge; live deployments next)
- **Global stores** with optional, consent-aware persistence (local, session, IndexedDB, memory or your own driver) and cross-tab sync
- **Every rendering mode**: SSR, streaming with Suspense / `defer` / async components, hybrid prerender, ISR with `revalidatePath`, client-only pages, static sites
- **Client navigation** (opt-in) with navigation state, `+loading`, prefetching, enhanced forms and native back-button support
- **Errors**: nested `+error` / `+404` pages, `ErrorBoundary`, a dev error overlay
- **HTTP**: `src/hooks.ts` middleware, ETag / 304, correct `HEAD`, optional `[[param]]` segments
- Server code (loaders, actions and their imports) is removed from client bundles
- This website, built with Fyrqo and Prismora

## 0.1: Two runtimes ✅

- **TS or Rust, app or API**: the same TypeScript compiled to native Rust (`--runtime rust`), byte-identical HTML, chosen per build; API-only mode per deploy
- **Rust crates from TS** with `#[fyrqo::export]` and `rust:` imports (Node-API addon in dev, Wasm at the edge, direct calls in Rust)
- **Cloudflare Rust Workers**, a native server binary, and **Tauri 2** apps with the backend in-process
- **OpenAPI 3.2**, request validation with RFC 9457 problems, an API reference page and a typed client
- **Realtime channels** over WebSocket and SSE, with RPC, rooms, presence and WebRTC signalling
- **`ctx.kv` / `ctx.db`** on SQLite, Workers KV and D1

## 0.1: Cloudflare ✅

- **Your `wrangler.jsonc`**, with typed `ctx.platform.env`, every binding running locally in `fyrqo dev`, and `wrangler deploy` with no flags ([Cloudflare](/docs/cloudflare))
- **Channels on Durable Objects**, one per room, with hibernation, on both runtimes
- **`ctx.files` on R2** and the **ISR cache in Workers KV**, shared by every isolate
- **Queues, crons and Durable Objects** from `src/worker.ts`, or from attributes in the Rust crate
- **Portable bindings**: `ctx.platform.env.KV`, `DB`, `FILES` and `JOBS` calls compile to Rust

## Next for runtimes

- Pub/sub adapters (Redis/Valkey) for rooms across server instances
- WebTransport, and a server-side WebRTC peer on the Rust runtime
- `#[derive(fyrqo::Schema)]` and `#[fyrqo::api]` for Rust-first endpoints; AsyncAPI for channels

## 0.2–0.4: Hosting and DX

- Stable status for every adapter after real deployments
- Vercel's native ISR cache out of the box
- Island children (static slots)
- Font fallbacks, and the Cloudflare Images loader for `<Image>` ([Images](/docs/images) are in: AVIF/WebP srcsets from the build, on both runtimes)
- Typed routes and typed loader data
- State-preserving HMR and source-mapped stacks in dev
- A Vite plugin for Node-only toolchains

## 0.5–0.8: App targets

| Target | Plan |
| --- | --- |
| **PWA** | Manifest and an offline-first service worker for hashed assets |
| **Browser extensions** | MV3 popup, options, side panel, content scripts; Chrome, Edge, Firefox, Safari |

Desktop and mobile apps (Tauri 2) shipped in 0.1; see [Apps](/docs/apps). The other targets exist in the repository as documented placeholders (`@fyrqo/target-*`), so their APIs can be designed in the open.

## 1.0

- VS Code extension and a devtools signal inspector
- Reproducible public benchmarks
- A stability policy: 18 months of LTS per major version
