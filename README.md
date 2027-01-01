<p align="center">
  <img src="brand/logo.svg" width="96" height="96" alt="Fyrqo logo">
</p>

<h1 align="center">Fyrqo</h1>

<p align="center">
  <strong>Ship HTML, not JavaScript.</strong><br>
  A TypeScript web framework with compiled signals, zero-JS-by-default pages and lazy islands.<br>
  It builds with Bun and runs on every runtime and host.
</p>

<p align="center">
  <a href="https://github.com/fyrqo/fyrqo/actions/workflows/ci.yml"><img src="https://github.com/fyrqo/fyrqo/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://www.npmjs.com/package/fyrqo"><img src="https://img.shields.io/npm/v/fyrqo?color=FF6A00" alt="npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-FF2D75" alt="MIT"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/fyrqo/fyrqo"><img src="https://api.scorecard.dev/projects/github.com/fyrqo/fyrqo/badge" alt="OpenSSF Scorecard"></a>
</p>

<p align="center">
  <a href="https://www.fyrqo.com"><b>www.fyrqo.com</b></a> ·
  <a href="https://www.fyrqo.com/docs">Docs</a> ·
  <a href="https://www.fyrqo.com/docs/quick-start">Quick start</a> ·
  <a href="https://www.fyrqo.com/llms.txt">llms.txt</a>
</p>

> **Status: beta.** Everything below is implemented and tested in real browsers. APIs may still change in minor versions before 1.0, always with a changeset and migration notes. The Rust and Duoryn runtimes, browser extensions and the Cloudflare, Vercel, Netlify and AWS Lambda adapters are [experimental](https://www.fyrqo.com/docs/support#hosts). See the [roadmap](https://www.fyrqo.com/docs/roadmap).

## Why Fyrqo

| | |
| --- | --- |
| **0 KB JS by default** | Pages render to HTML on the server. A page with no interactive components ships no JavaScript. |
| **Islands, inferred** | Components that use `signal()` or event handlers are detected by the compiler and become islands automatically. No directives are needed. |
| **Tiny when you do need JS** | The budget for the full signals and DOM runtime is **6.7 KB brotli**. The default island loader is under **1.82 KB** and is inlined only on pages that use it. |
| **Global state, persisted** | `defineStore()` gives every island the same store: one instance per page in the browser and one per request on the server. Persistence is opt-in: choose the storage (local, session, IndexedDB, memory or your own), which fields, versioned migrations, cross-tab sync, and wait for cookie consent if you need to. About 5.9 KB. |
| **No hydration tax** | Islands load when visible, when idle or on first interaction. Clicks made before an island is live are captured and replayed. |
| **Compiled, fine-grained** | TSX compiles to template cloning plus direct signal→DOM bindings. There is no virtual DOM and no re-rendering of components. |
| **Instant navigation, zero JS** | Speculation Rules prerender the next page on hover, and cross-document View Transitions animate it. Or opt into client navigation (10 KB): no reloads, `+loading` states, a navigation state for your own animations, enhanced forms and a native back button. |
| **Every rendering mode** | SSR, streaming (`<Suspense>`, `defer`, async components), prerender at build, ISR with `revalidatePath`, client-only pages and static sites, chosen per page. |
| **Errors, contained** | Nested `+error` / `+404` pages render inside your layouts with the right status; `ErrorBoundary` for parts of a page; a dev error overlay. |
| **Safe and correct HTTP** | Server code never reaches client bundles. Middleware in `src/hooks.ts`, ETag / 304, correct `HEAD`, security headers, same-origin form actions. |
| **Runs anywhere** | The server is `(Request) => Response`. Adapters: Bun, Node, Deno, Cloudflare Workers/Pages, Vercel, Netlify, AWS Lambda, static (SSG), or a native server in Rust. |
| **[Three runtimes](https://www.fyrqo.com/docs/runtimes)** | Write TypeScript and build the server as TypeScript, Rust or [Duoryn](https://www.fyrqo.com/docs/duoryn) (a native program for Linux on x86-64 and ARM64). |
| **[Browser extensions](https://www.fyrqo.com/docs/extension)** | Build an extension for Chrome and Firefox from the pages, islands and stores of your app, with a background script and content scripts. |
| **[Custom elements](https://www.fyrqo.com/docs/elements)** | Register web components on the pages that use them and listen to typed events in TSX. |
| **[Named services](https://www.fyrqo.com/docs/services)** | Share defaults and override routes, plugins and hosts per service. Switch traffic with the built-in [blue-green proxy](https://www.fyrqo.com/docs/blue-green). |
| **[Typed APIs](https://www.fyrqo.com/docs/grpc)** | Serve unary gRPC and Connect from POST contracts. Use [realtime channels](https://www.fyrqo.com/docs/realtime) for events, rooms and presence. |
| **[Budgets in CI](https://www.fyrqo.com/docs/budgets)** | `fyrqo build` checks compressed JS and CSS sizes. Set limits by route and loading phase. |

## Quick start

```sh
bun create fyrqo my-app
cd my-app
bun run dev
```

The build tooling needs [Bun](https://bun.sh) 1.4.5+. The output runs on Bun, Node 20+, Deno, edge runtimes or any static host.

## A taste

```tsx
// src/components/Counter.tsx: uses a signal and a click handler, so it becomes an island
import { signal } from 'fyrqo'

export function Counter(props: { start?: number }) {
  const count = signal(props.start ?? 0)
  return <button onClick={() => count.value++}>Clicked {count.value} times</button>
}
```

```tsx
// src/routes/+page.tsx: static HTML, so it ships no JS of its own
import { Counter } from '../components/Counter.tsx'

export const head = { title: 'Home' }
export const loader = async () => ({ user: 'Ada' })

export default function Home(props: { data: { user: string } }) {
  return (
    <main>
      <h1>Hello {props.data.user}</h1>
      <Counter start={1} />            {/* loads when visible */}
      <Counter client:load />          {/* or: client:idle, client:interaction */}
    </main>
  )
}
```

### Routing

```
src/routes/
  +layout.tsx            wraps every page
  +page.tsx              /
  +404.tsx               not-found page
  +error.tsx             error page (any folder)
  +loading.tsx           shown while a page loads or streams
  blog/[slug]/+page.tsx  /blog/:slug   (loader, head, entries() for SSG)
  (marketing)/about/...  /about        (groups don't affect the URL)
  api/hello/+server.ts   GET/POST/... endpoints returning Response
  feed.xml/+server.ts    /feed.xml
```

Pages can export `loader`, `action` (progressive-enhancement form posts, with an origin check), `head`, `cache`, `prerender`, `revalidate`, `ssr` and `entries`. Folders can add `+error.tsx`, `+404.tsx` and `+loading.tsx`; `[[optional]]` segments are supported.

### Global state

```ts
// src/stores/cart.ts
export const cartStore = defineStore('cart', () => {
  const ids = signal<string[]>([])
  return { ids, count: computed(() => ids.value.length), add: (id: string) => (ids.value = [...ids.value, id]) }
}, { persist: { storage: 'indexeddb', sync: true } })

// any island
const cart = useStore(cartStore)
```

`fyrqo/store` also has `persisted(key, initial)` for one value, `searchParam(name)` for URL state and `resource(fetcher, { cacheKey })` for cached async data.

### Deploy

```ts
// fyrqo.config.ts
import { defineConfig } from 'fyrqo/config'
import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare'

export default defineConfig({
  adapter: cloudflareAdapter(),
  budgets: { clientJs: 10, css: 20 }, // KB, brotli
})
```

| Adapter | Output | Tested on |
| --- | --- | --- |
| `fyrqo/adapters/bun` (default) | `dist/index.js`, a self-contained server | Bun, in real browsers |
| `fyrqo/adapters/static` | Prerendered HTML for any static host (GitHub Pages, Cloudflare Pages, Netlify, S3) | real browsers (this website) |
| `fyrqo/adapters/node` | `node:http` server, Node 20+ | Node 22 |
| `fyrqo/adapters/cloudflare` | Workers with static assets (or Pages) from your `wrangler.jsonc`; typed, local bindings in dev | workerd (`wrangler dev`) |
| `fyrqo/adapters/vercel` | Build Output API v3, edge function | Vercel Edge Runtime |
| `fyrqo/adapters/netlify` | Functions v2 | Node 22, called as Netlify calls it |
| `fyrqo/adapters/deno` | `Deno.serve` entry | Deno 2 |
| `fyrqo/adapters/aws-lambda` | Function URL / HTTP API v2 handler | Node 22, with Lambda v2 events |
| `fyrqo/adapters/rust` | one native binary + Dockerfile (Rust runtime) | the binary, natively |
| `fyrqo/tauri` | desktop and mobile apps (Tauri 2) | unit tests; see below |
| `fyrqo/extension` | a folder and a zip for each of Chrome and Firefox (Manifest V3) | Chrome and Firefox |

Every server adapter runs the same checks (pages, islands, prerender, ISR, streaming, client-only pages, 304s, HEAD, CSRF, middleware, error pages) on its real runtime in CI: `bun run e2e:runtimes`, including the Rust binary and the Rust Worker under workerd. Live deployments to each host are the next step before calling them stable.

### Three runtimes: TypeScript, Rust or Duoryn

Write TypeScript. `fyrqo build --runtime rust` compiles pages, loaders, endpoints, hooks and channels to Rust, with byte-identical HTML. A call of an npm package stays JavaScript, which Bun runs beside the binary. `fyrqo build --runtime duoryn` makes a native program for Linux on x86-64 and ARM64 that answers the endpoints and pages it can compile, with the rest as JavaScript in Bun beside it. `fyrqo dev` runs on the runtime you build for. To build an API under `/api` on any runtime, set `backend.routes.include` to `['/api']`. A [build with no pages](https://www.fyrqo.com/docs/api-mode) leaves out the page renderer and island scripts.

You can also import Rust crates and [`.duo` files](https://www.fyrqo.com/docs/duoryn) into TypeScript.

```rust
// server/src/lib.rs
#[fyrqo::export]
pub fn slugify(title: &str) -> String { /* … */ }
```

```ts
import { slugify } from 'rust:my_server' // a native addon in dev, a direct call in the Rust build
```

Also built in: **OpenAPI 3.2** with request validation and RFC 9457 errors, an API reference page and a typed client; **realtime channels** (WebSocket/SSE, RPC, rooms, presence, WebRTC signalling); `ctx.kv` / `ctx.db` (SQLite, Workers KV, D1). **Tauri 2** apps can run the whole Rust backend in-process, offline. See [Runtimes](docs/guide/runtimes.md).

[PWA support and app icons](docs/guide/pwa.md) are built in. The [roadmap](https://www.fyrqo.com/docs/roadmap) tracks paused targets and tooling.

## How it compares

These are design differences, not benchmark claims. Benchmarks you can run are in [`benchmarks/`](benchmarks).

| | Fyrqo | Typical SPA meta-framework | Islands frameworks | Resumable frameworks |
| --- | --- | --- | --- | --- |
| JS on a static page | 0 | framework + router + page | 0 | small loader |
| Choosing what's interactive | inferred by the compiler | everything | manual directives | inferred |
| Hydration | lazy, per island, replays early events | whole page | per island | none (resumes) |
| Reactivity | compiled fine-grained signals | varies (often VDOM) | depends on UI lib | signals |
| Navigation | MPA + Speculation Rules, or an opt-in 10 KB client router | client router | MPA | MPA/SPA |
| Server contract | Web `Request`/`Response` | varies | varies | varies |

## Repository

```
packages/
  fyrqo/         the one published package: CLI, public API, adapters and targets
    src/cli/       CLI (dev/build/preview) + the public entry points (fyrqo, fyrqo/server, …)
    src/core/      signals, computed, effects, context, For/Show
    src/compiler/  TSX → DOM / SSR code, island detection (oxc)
    src/dom/       client runtime, island loader, client router
    src/server/    request handler, SSR runtime, document defaults
    src/router/    file routes, matching, route module types
    src/store/     global stores, optional persistence, cross-tab sync
    src/serve/     the HTTP server for Bun, Node and Deno (WebSocket included)
    src/openapi/   s.* schemas, route(), validation, OpenAPI 3.2, typed client
    src/api-docs/  the API reference page
    src/realtime/  channels, client, WebRTC signalling
    src/data/      ctx.kv / ctx.db drivers
    src/adapters/  bun, static, node, deno, cloudflare, vercel, netlify, aws-lambda, rust, utils
    src/targets/   tauri (desktop + mobile), extension (Chrome + Firefox). PWA and icons are built in (`pwa`, `icon`)
    test/<area>/   each area's tests
  create-fyrqo/  project scaffolder
crates/        fyrqo (Rust runtime), fyrqo-macros, fyrqo-server, fyrqo-worker, fyrqo-tauri
examples/      basic (islands), blog (SSG), rust-app (Rust runtime + server crate)
e2e/           real-browser and adapter tests
docs/          guide (the user docs www.fyrqo.com shows), architecture, roadmap, RFCs, ADRs
brand/         logo, wordmark, colours
```

```sh
bun install
bun run lint && bun run typecheck && bun run test   # unit tests
bun run e2e                                         # browser + adapter tests (needs Chrome)
bun run size                                        # framework size budgets
bun run gen                                         # regenerate spec types, Rust defaults, config docs
bun run preflight                                   # what CI runs on a pull request, before the push
```

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [ARCHITECTURE.md](docs/ARCHITECTURE.md) before opening a PR.

## License

[MIT](LICENSE). The Fyrqo name and logo identify the official project; see [brand/BRAND.md](brand/BRAND.md).
