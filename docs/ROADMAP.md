# Roadmap

Fyrqo is a long-term project. Versions follow semver; until 1.0, minor versions may break APIs, always with a changeset and migration notes.

## Phase 1: Foundation and core (0.1) ✅

- [x] Monorepo, strict TypeScript, Biome, Changesets, lefthook, CI
- [x] Brand: logo set, wordmark, colours, PNG export
- [x] `@fyrqo/core` signals, computed, effects, batch, untrack, ownership, context, `For`/`Show`/`mapArray`
- [x] `@fyrqo/compiler` TSX → DOM templates / SSR strings, inferred islands, Bun plugin
- [x] `@fyrqo/dom` runtime (3 KB brotli) + island loader (<1 KB) with event replay
- [x] `@fyrqo/server` handler, loaders, actions, endpoints, head, CSS inlining, Speculation Rules, View Transitions
- [x] `@fyrqo/router` `+page`/`+layout`/`+server`/`+404`, params, rest params, groups
- [x] `fyrqo` CLI: `dev` (live reload), `build` (size report + budgets), `preview`
- [x] Adapters: bun, static, node, cloudflare, vercel, netlify, deno, aws-lambda, each tested on its real runtime (`bun run e2e:runtimes`)
- [x] `create-fyrqo`, examples, real-browser e2e
- [ ] Source maps through the compiler
- [x] Publishable packages: TypeScript source for Bun's bundler plus `.d.ts` declarations for any tsconfig, checked by a clean-install e2e test
- [x] Lighthouse 100/100/100/100 (mobile) on `examples/basic`, with a CI gate
- [x] Brotli/gzip compression in the Bun and Node servers
- [x] `apps/site`: fyrqo.com marketing site and 23-page docs, built with Fyrqo + Prismora (static adapter), Lighthouse 100×4 (mobile)

## Phase 1.5: State (0.1) ✅

- [x] `@fyrqo/store`: `defineStore`/`useStore`, one instance per page (browser) and per request (server)
- [x] Server → browser state snapshot (`#fyrqo-state`)
- [x] Persistence: localStorage, sessionStorage, IndexedDB, memory, custom drivers; `version` + `migrate`, `pick`/`omit`
- [x] Cross-tab sync (BroadcastChannel)
- [x] Persistence is opt-in, with `enabled` for cookie consent
- [x] `persisted`, `searchParam`, `resource` (stale-while-revalidate cache)
- [x] `onMount` and request scopes in core
- [x] Build: CSS fonts/images emitted as hashed files; Latin font subsets preloaded

## Phase 1.6: Rendering, navigation, HTTP (0.1) ✅

- [x] Nested `+error` / `+404`, `ErrorBoundary`, dev error overlay
- [x] Opt-in client navigation: navigation state, `+loading`, prefetch, enhanced forms, `historyLayer`
- [x] Streaming SSR: `Suspense`, `Await` + `defer`, async components, render timeout
- [x] Hybrid prerender, ISR (`revalidate`, `revalidatePath`, pluggable cache), client-only pages (`ssr = false`)
- [x] Server-only exports stripped from client bundles
- [x] `src/hooks.ts` middleware, ETag / 304, `HEAD`, optional `[[param]]` segments

## Phase 1.7: Runtime matrix (0.1) ✅

- [x] `backend.runtime: 'ts' | 'rust'` × `backend.mode: 'app' | 'api'`, chosen per build / per deploy
- [x] TSX → Rust compiler (no JS engine): pages, layouts, loaders, actions, endpoints, hooks, channels; portable-TS check in dev; byte-identical HTML (`bun run e2e:rust`)
- [x] Crates `fyrqo`, `fyrqo-macros` (`#[fyrqo::export]`, `rust:` imports via Node-API / Wasm), `fyrqo-server`, `fyrqo-worker` (Cloudflare Rust Worker), `fyrqo-tauri`
- [x] `@fyrqo/serve` and `fyrqo-server` pass one conformance suite (Bun, Node, Deno, Rust)
- [x] `@fyrqo/openapi` (OpenAPI 3.2, RFC 9457, Standard Schema, typed client), `@fyrqo/api-docs`
- [x] `@fyrqo/realtime`: typed channels over WebSocket, SSE + POST and Tauri IPC; RPC, rooms, presence, WebRTC signalling
- [x] `@fyrqo/data`: `ctx.kv` / `ctx.db` on memory, SQLite, Workers KV, D1
- [x] `@fyrqo/target-tauri`: desktop + mobile, Rust backend in-process, Android back button
- [x] Every option in one schema with generated docs; defaults generated for Rust; `scripts/standards.ts` + monthly check
- [ ] Tauri: a real desktop build in CI (needs WebKitGTK); Android/iOS builds
- [ ] WebSockets on Cloudflare (Durable Objects); pub/sub adapters (Redis/Valkey)
- [ ] WebTransport; server-side WebRTC peer (Rust)
- [ ] `#[derive(fyrqo::Schema)]` / `#[fyrqo::api]` for Rust-first endpoints; AsyncAPI 3.1 docs for channels

## Phase 2: Hosting and DX (0.2–0.4)

- Verify cloudflare, vercel, netlify, deno and aws-lambda adapters with real deployments, then mark them stable
- Island children (static slots passed through without re-rendering)
- `@fyrqo/image`: responsive `srcset`, AVIF/WebP, width/height for CLS
- Fonts: self-hosting with `size-adjust` fallbacks
- Typed routes (`href()` with param checking) and typed loader data
- Component-level HMR that keeps signal state; source-mapped stacks in dev
- A Vite/Rollup plugin (`unplugin`) so the compiler works for Node-only toolchains

## Phase 3: App targets (0.5–0.8)

- **PWA**: manifest, offline-first service worker for hashed assets
- **Browser extensions**: MV3 popup, options, side panel, content scripts and background, for Chrome, Edge, Firefox and Safari

## Phase 4: Ecosystem and 1.0

- VS Code extension and TypeScript plugin (island/static hints inline)
- Devtools: signal graph inspector
- i18n, forms and validation helpers, auth recipes
- Reproducible public benchmarks (size, TTI, INP, SSR throughput)
- 1.0 with a stability policy: LTS for 18 months per major

## Later (RFC first)

- A custom-renderer API in core, which enables a native mobile renderer
- Partial prerendering (static shell + streamed dynamic holes)
