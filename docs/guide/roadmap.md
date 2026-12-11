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

## 0.4: Cloudflare ✅

- **Your `wrangler.jsonc`**, with typed `ctx.platform.env`, every binding running locally in `fyrqo dev`, and `wrangler deploy` with no flags ([Cloudflare](/docs/cloudflare))
- **Channels on Durable Objects**, one per room, with hibernation, on both runtimes
- **`ctx.files` on R2** and the **ISR cache in Workers KV**, shared by every isolate
- **Queues, crons and Durable Objects** from `src/worker.ts`, or from attributes in the Rust crate
- **Portable bindings**: `ctx.platform.env.KV`, `DB`, `FILES` and `JOBS` calls compile to Rust

## 0.2–0.8 ✅

- **0.2**: response headers and security options, the same on every host and both runtimes
- **0.3**: app icons and PWA from the config; islands adopt the server's HTML instead of rendering again
- **0.4**: [Cloudflare](/docs/cloudflare) in full (see above)
- **0.5**: typed routes and `href()`; `#[derive(fyrqo::Data)]` gives Rust types their TypeScript type and JSON Schema
- **0.6**: [responsive images](/docs/images) on both runtimes; link preview images
- **0.7**: [translation](/docs/i18n), phase 1; one package (`fyrqo`), installing 13 packages; `fyrqo migrate`
- **0.8**: ISR `serveStale`, adapters at `fyrqo/adapters/<name>`, and fixes from a full audit

## Accepted, being built

| RFC | What it adds |
| --- | --- |
| 0014 Before paint | Your own small scripts that run before the first paint, stores reflected to `<html>` with no script to write, and whether the server's or the browser's data shows first |
| 0015 Server-only code | `*.server.ts`, `src/server/` and `fyrqo/server-only` can't reach the browser (the build fails); only `FYRQO_PUBLIC_` environment variables do |
| 0016 State | The same stores in the browser and on the server (request, session or app scope), updates only for real changes, keyed lists, nested updates, resources with a shared cache and retries, mutations with rollback, typed serialization, reset, revert, dirty tracking, undo and redo |
| 0017 Performance contract | Every cache bounded, unused features cost nothing, and CI checks for speed, memory and leaks in both runtimes |
| 0018 Enterprise readiness | Cookies, sessions, guards and auth recipes, rate limits, idempotency keys, logs, OpenTelemetry, audit events, SBOM and signed releases, a strict security preset (CSP nonces, SRI, Trusted Types, PCI script inventory), accessibility checks, a support policy |
| 0019 APIs and end-to-end types | One app, app and API on two domains, isolated services in one repository, or separate repositories: every caller typed from the server's schemas. Plus typed errors, uploads, ranges, pagination, webhooks, versions, a breaking-change check and an in-process test client |
| 0020 Principles enforced | Every default changeable or listed as fixed by design, no-JS and type-escape checks in CI, type tests for every public export |
| 0021 Schemas from any source | Fyrqo's `s.*`, JSON Schema (TypeBox) or any Standard Schema library (Zod, Valibot, ArkType), ORM recipes, validators compiled ahead of time on both runtimes |
| 0022 Project setup | `bun create fyrqo` asks what you're building (app with API, app only, API only, static), the layout, types, schema library, runtime, host and extras; `fyrqo init`, `fyrqo add` and `fyrqo generate` for existing projects |
| 0023 Data drivers and jobs | `ctx.kv`, `ctx.db` and `ctx.files` take any driver (Postgres, S3, Redis, your own); background jobs with retries and schedules on every host |
| 0024 Testing kit | `fyrqo/test`: render islands, fresh stores, fake request contexts, the whole app called in-process with types |
| 0025 Outbound HTTP | `fetch()` in loaders, actions and endpoints on both runtimes, as the Fetch standard describes it for servers, with pooled connections, HTTP/2 and limits |
| 0026 Server capacity | Every core used on both runtimes (worker threads in Rust, worker processes in TypeScript), 10% of the machine left free by default, and a `503` instead of a freeze when full |

## Next for runtimes

- Pub/sub adapters (Redis/Valkey) for rooms across server instances
- WebTransport, and a server-side WebRTC peer on the Rust runtime
- `#[fyrqo::api]` for Rust-first endpoints; AsyncAPI for channels

## Hosting and DX

- Stable status for every adapter after real deployments
- Vercel's native ISR cache out of the box
- Island children (static slots)
- Font fallbacks, and the Cloudflare Images loader for `<Image>`
- Translation, the later phases of RFC 0007
- State-preserving HMR and source-mapped stacks in dev
- A Vite plugin for Node-only toolchains

## App targets

- **Browser extensions**: MV3 popup, options, side panel, content scripts; Chrome, Edge, Firefox, Safari
- **Tauri**: desktop builds in CI, and Android and iOS builds

PWAs shipped in 0.3, and desktop and mobile apps (Tauri 2) in 0.1; see [PWA](/docs/pwa) and [Apps](/docs/apps).

## 1.0

- A VS Code extension and a devtools panel for signals and stores
- Reproducible public benchmarks, written by CI (RFC 0017)
- A third-party security audit
- The stability policy: 18 months of LTS per major version, with security fixes (RFC 0018)
