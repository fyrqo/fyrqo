# fyrqo

## 0.8.0

### Minor Changes

- 8d4790d: `app.isr.serveStale` (default `true`, the behaviour so far): past `revalidate`, `true` serves the cached page at once and renders a fresh one behind it; `false` makes the request wait for a fresh render (still one render for requests arriving together), and `Cache-Control` drops `stale-while-revalidate` so CDNs don't serve an old copy either. Both runtimes.
  
  Fixed: a copy older than `revalidate` + `isr.staleWhileRevalidate` is no longer served from a store that keeps it (the in-memory store, and every store in the Rust runtime): it renders fresh.
- 634d975: `fyrqo` depends on `oxc-parser` alone: a fresh app installs 4 packages instead of 14, and `fyrqo` lists no `peerDependencies` (RFC 0013, amended). The packages of external tools and optional features are your app's own dev dependencies: Fyrqo finds them in your app, and a build that needs one that is missing stops with the command that installs it. Each feature's docs start with that command, the CLI page lists them all, and `fyrqo add images | icons | og | cloudflare | tauri` runs it. `magic-string` is replaced by a small module of Fyrqo's own; compiled output is unchanged.
  
  **Upgrading from 0.7.** Apps using `<Image>`, app icons, og images, Cloudflare or Tauri install those packages themselves:
  
  ```bash
  bun add -d @jsquash/avif @jsquash/jpeg @jsquash/oxipng @jsquash/png @jsquash/resize @jsquash/webp  # <Image> with JPEG, PNG, WebP or AVIF files
  bun add -d @resvg/resvg-wasm                                   # an SVG `icon`
  bun add -d satori @resvg/resvg-wasm @fontsource/inter          # `og` link preview images
  bun add -d wrangler @cloudflare/workers-types                  # the Cloudflare adapter (typed bindings, local dev)
  bun add -d @tauri-apps/api                                     # fyrqo/tauri/client
  ```
  
  No migration command is needed: a build that misses one of them says which command to run. Apps that already installed `satori`, `@fontsource/inter`, `wrangler`, `@cloudflare/workers-types` or `@tauri-apps/api` (0.7's optional peers) keep them; what is new is the codecs and resvg, which 0.7 installed with `fyrqo`. Generated image file names change once (an SVG or GIF is now named by its bytes alone), and `fyrqo migrate one-package` adds `og`'s packages at `latest`.

### Patch Changes

- 817c313: Adapters are named by the path an app imports them from, `fyrqo/adapters/node` or `fyrqo/tauri`, in build messages and errors, not by the `@fyrqo/adapter-*` packages they replaced in 0.7. Code that compares `adapter.name` compares against the new names.
- 23d00e2: `href` imported from `fyrqo/router` (what `fyrqo migrate one-package` writes for `@fyrqo/router`) is inlined and route-checked again, and compiles to Rust: the compiler only knew the old name.

## 0.7.1

### Patch Changes

- f23bd2e: Build-time fixes: the inline locale and preference scripts escape `<`, `>`, U+2028 and U+2029 in config text, so a
  value cannot end the `<script>`; CSP hashes of `head` scripts end a script at `</script >` as browsers
  do; reading `#[derive(Data)]` attributes and og card HTML can no longer take exponential time, and an attribute with
  a `]` inside a string is read.
- f23bd2e: `date()` from `fyrqo/fmt` (TS and Rust) and `buildPath`/`href` run in linear time: a pattern with many unclosed `[`,
  or a `[...rest]` value with a long run of `/`, was quadratic. Output is unchanged.
- f23bd2e: Request validation no longer takes quadratic time on crafted input (ReDoS): a long run of digits in a number query
  param, path param or form field (`000…0x`), or an `s.string().email()` value full of dots, took seconds per request
  at 100 kB. The same values pass and fail as before. `buildUrl` and the OpenAPI path of a route are linear too.
- bd0050b: The service worker's registration script catches a failed registration. Leaving a page before it settled logged an uncaught `InvalidStateError` in Firefox (and failed tests that check for console errors); a missing worker only means no offline copy yet.

## 0.7.0

### Minor Changes

- f5f000e: Translation, phase 1 (RFC 0007). Add `i18n: { locales: ['en', 'es', 'ar'] }` to the config and write plain English: the compiler extracts JSX text, translatable attributes and `head` strings into gettext `.po` catalogs under `locales/` and compiles them into lookups (`fyrqo/i18n`: `t`, `m`, `plural`, `select`, `l`, `locale`, `locales`, `setLocale`). Locales live in the URL (`prefix-except-source`, `prefix`, `domain`, `query` or `none`), detected from the URL, a cookie and `Accept-Language` (never for crawlers), with `ctx.locale` in loaders, actions and endpoints, links, redirects and forms localized, unknown locale prefixes answered 404, `lang`/`dir`, `hreflang` alternates, canonical and `og:locale` in the head, one static page per locale and a sitemap, and per-locale island catalogs preloaded with the page. `setLocale()` switches language in place in one frame (the switch loads on first use). `fyrqo i18n extract|status|check|add|prune` manages the catalogs. `preference()` in `fyrqo/store` adds reader preferences kept in a cookie and rendered by the server before paint. Apps without `i18n` build byte for byte as before. The Rust runtime renders every locale the same as the TS runtime.
- 4f6094b: `fyrqo migrate one-package` moves an app from the `@fyrqo/*` packages to `fyrqo` alone. It rewrites imports such as `@fyrqo/adapter-node` to `fyrqo/adapters/node` in code and tsconfig, removes `@fyrqo/*` from `package.json` and depends on `fyrqo`; then run your install. An old import that has no public path now is reported, not changed. The old packages keep working until you run it: each one's last release re-exports its new path.
- 4f6094b: `fyrqo` installs 13 packages instead of 122 (RFC 0013). Link preview images (`og`) are drawn with `satori` and the Inter font, which are now optional peers: run `fyrqo add og` in an app that uses `og` (`fyrqo migrate one-package` adds them for you), and a build without them says so. `magic-string` 1.x.
- 24a76f5: Fyrqo is one package (RFC 0010). The adapters and the Tauri target are part of `fyrqo` now, under new import paths, and an app needs no other Fyrqo dependency:
  
  | Before | Now |
  | --- | --- |
  | `@fyrqo/adapter-node` (and every other adapter) | `fyrqo/adapters/node` |
  | `@fyrqo/adapter-cloudflare/runtime` | `fyrqo/adapters/cloudflare/runtime` |
  | `@fyrqo/target-tauri`, `@fyrqo/target-tauri/client` | `fyrqo/tauri`, `fyrqo/tauri/client` |
  
  `bunx fyrqo migrate one-package` makes these changes for you (imports, tsconfig and `package.json`).
  
  Every other import (`fyrqo`, `fyrqo/server`, `fyrqo/config`, …) is unchanged. `wrangler`, `@cloudflare/workers-types` and `@tauri-apps/api` are optional peers of `fyrqo`, installed by the apps that deploy there (`fyrqo add cloudflare` does it). The `@fyrqo/*` packages get one last release that re-exports the new paths, and are then deprecated; replace them in your imports and remove them from `package.json`. `fyrqo sync` writes the route, channel and API types for the new paths (`fyrqo/router`, `fyrqo/realtime`, `fyrqo/client`).
  
  `create-fyrqo`: new apps depend on `fyrqo` alone and import their adapter from `fyrqo/adapters/<name>`.

### Patch Changes

- e919d78: The service worker (`pwa.offline`) no longer downloads the whole build on a visitor's first page: at install it fetches the `precache` pages and the build files they load (named in their HTML, then imported statically), and caches other files when a page first uses them. On www.prismora.design that is about 80 files (0.9 MB) instead of 1,486 (10 MB). A cache that fails to answer now falls back to the network instead of failing the request (pages could hang with a module that never loaded), and one missing `precache` page no longer stops the worker from installing. Files a page shows from `public/` (its icon, images, fonts, the manifest) now have a copy offline too.

## 0.6.1

### Patch Changes

- a8cd6da: The default `Permissions-Policy` no longer names `browsing-topics`: browsers removed the Topics API, and Chrome logged a warning for the unknown feature in every page and frame.
- Updated dependencies [a8cd6da]
  - @fyrqo/config@0.6.1
  - @fyrqo/adapter-cloudflare@0.6.1
  - @fyrqo/adapter-rust@0.6.1
  - @fyrqo/data@0.6.1
  - @fyrqo/dom@0.6.1
  - @fyrqo/image@0.6.1
  - @fyrqo/serve@0.6.1
  - @fyrqo/server@0.6.1
  - @fyrqo/router@0.6.1
  - @fyrqo/adapter-bun@0.6.1
  - @fyrqo/realtime@0.6.1
  - @fyrqo/compiler@0.6.1
  - @fyrqo/openapi@0.6.1
  - @fyrqo/api-docs@0.6.1
  - @fyrqo/core@0.6.1
  - @fyrqo/fmt@0.6.1
  - @fyrqo/store@0.6.1

## 0.6.0

### Minor Changes

- 5787166: Responsive images (RFC 0005). `import hero from './hero.jpg'` gives an `ImageSource`, and `<Image src={hero} alt="…" sizes="…" />` from `fyrqo/image` renders a `<picture>` with AVIF and WebP sources and a fallback in the image's own format, `srcset` at `images.widths` (never upscaled) or at `1x`/`2x` for a fixed `width`, `width`/`height` against layout shift, `loading="lazy" decoding="async"` with `sizes="auto, …"`, and `fetchpriority="high"` on the first large image of each page (or the one marked `priority`). The build encodes with the Squoosh codecs (jSquash, WebAssembly, build time only) in a worker pool (`images.jobs`), caches by content in `.fyrqo/cache/images` and serves the files as immutable under `/_fyrqo/img/`; `fyrqo dev` encodes on demand. Files under `public/` listed in `images.public` are looked up by path, and other strings can go through a runtime loader (`'vercel'`, `'netlify'` or a URL template; the Vercel adapter writes the matching `images` config). The Rust runtime renders the same markup byte for byte. Image imports are now `ImageSource` objects (they were file URLs).
- 288d6b7: Link preview images: `og: true` draws a 1200 × 630 PNG for every prerendered page from its title and description (the built-in card or your `src/og.tsx`), and adds the `og:` and `twitter:` tags (RFC 0008).

### Patch Changes

- Updated dependencies [5787166]
- Updated dependencies [288d6b7]
  - @fyrqo/image@0.6.0
  - @fyrqo/compiler@0.6.0
  - @fyrqo/config@0.6.0
  - @fyrqo/core@0.6.0
  - @fyrqo/server@0.6.0
  - @fyrqo/dom@0.6.0
  - @fyrqo/adapter-cloudflare@0.6.0
  - @fyrqo/adapter-rust@0.6.0
  - @fyrqo/data@0.6.0
  - @fyrqo/serve@0.6.0
  - @fyrqo/router@0.6.0
  - @fyrqo/store@0.6.0
  - @fyrqo/realtime@0.6.0
  - @fyrqo/adapter-bun@0.6.0
  - @fyrqo/openapi@0.6.0
  - @fyrqo/api-docs@0.6.0
  - @fyrqo/fmt@0.6.0

## 0.5.0

### Minor Changes

- 2929509: Rust: `#[derive(fyrqo::Data)]` gives a type its exact TypeScript type and JSON Schema from serde's attributes (renames, tagged, adjacent and untagged enums, `skip`, `default`, `flatten`), so `rust:` imports return exact types in `rust.d.ts`. `fyrqo sync` writes `.fyrqo/rust/routes.rs` for apps with a crate: `fyrqo::routes!()` gives one type per route id with a params struct and `href`, and `AppBuilder::page_loader`, `page_action` and `endpoint` register handlers by route type. The Rust runtime supports `ctx.search`, `props.search` and `href()` with the same output as the TS runtime.
- 2929509: Typed routes (RFC 0004). `fyrqo sync`, `dev` and `build` write `.fyrqo/types/routes.d.ts`, and types take a route id: `PageProps<'/blog/[slug]'>` reads `data` from the page's loader and `form` from its action, `RequestContext<'/blog/[slug]'>` and `LayoutProps<'/blog'>` type `params`. The compiler fails the build when an id doesn't match its file (`routes.checkIds`). `href('/blog/[slug]', { slug }, { search, hash })` from `fyrqo` and `fyrqo/navigation` builds type-checked links, inlined when its arguments are literals. A page or endpoint can `export const search = s.object(…)` to get a parsed, defaulted and typed `ctx.search` / `props.search`; invalid values fall back to their defaults, or answer 400 with `routes.invalidSearch: '400'`. The API client (`createClient`) takes route ids typed from endpoint handlers (`json()` is now typed), and `connect('chat')` is typed from `src/channels`. `fyrqo migrate typed-routes` rewrites generic `PageProps<T>` uses; the generic forms keep working. The starter uses route ids.

### Patch Changes

- Updated dependencies [2929509]
  - @fyrqo/router@0.5.0
  - @fyrqo/compiler@0.5.0
  - @fyrqo/config@0.5.0
  - @fyrqo/server@0.5.0
  - @fyrqo/openapi@0.5.0
  - @fyrqo/realtime@0.5.0
  - @fyrqo/dom@0.5.0
  - @fyrqo/adapter-cloudflare@0.5.0
  - @fyrqo/adapter-rust@0.5.0
  - @fyrqo/data@0.5.0
  - @fyrqo/serve@0.5.0
  - @fyrqo/adapter-bun@0.5.0
  - @fyrqo/api-docs@0.5.0
  - @fyrqo/core@0.5.0
  - @fyrqo/fmt@0.5.0
  - @fyrqo/store@0.5.0

## 0.4.0

### Minor Changes

- 9b8f2b0: `fyrqo add cloudflare` installs the Cloudflare adapter with wrangler and the Workers types, writes a `wrangler.jsonc` (or lists the keys to remove from an existing config) and sets the adapter in `fyrqo.config.ts`. `bun create fyrqo --adapter cloudflare` starts a new Workers app. The new Cloudflare guide covers setup, bindings, dev, `src/worker.ts`, channels, storage, Rust, environments and migration.
- 9b8f2b0: Channels on Cloudflare Workers run on Durable Objects, one per room, with WebSocket hibernation: the build adds the `FYRQO_CHANNELS` binding and the `FyrqoChannels` class (declared with `exports`, or a migration when the app uses `migrations`). New client option `connect(name, { room })` joins a room on connect, on every host. `cloudflareAdapter({ realtime: 'isolate' })` keeps the previous behaviour.
- 9b8f2b0: `fyrqo dev` on Cloudflare runs `src/worker.ts` in a local Worker under `wrangler dev` (it needs Node.js on `PATH`): Durable Objects and Workflows answer your loaders, queue messages reach `queue`, and `POST /_fyrqo/dev/scheduled?cron=…` runs `scheduled`.
- 9b8f2b0: Cloudflare bindings are typed and work in dev (RFC 0003):
  
  - `fyrqo sync` (and `fyrqo dev`) run `wrangler types` on your `wrangler.jsonc` and write `.fyrqo/types/cloudflare.d.ts`, so `ctx.platform.env.DB` is a `D1Database` in loaders, actions, endpoints, hooks and channels, with the binding types imported from `@cloudflare/workers-types` (no runtime globals next to the DOM lib). Without wrangler, `platform.env` is a plain record and one line says what to install. `wrangler` and `@cloudflare/workers-types` are optional peer dependencies.
  - `fyrqo dev` gives loaders real local bindings (KV, D1, R2, queues, vars, `.dev.vars` secrets) through Wrangler's `getPlatformProxy()`, kept across rebuilds, restarted when `wrangler.jsonc` changes, and stopped on exit. Data is kept in `.wrangler/state`, shared with `wrangler dev` (`dev.persist` to change it).
  - Adapters can provide `types` and `devPlatform` hooks.
- 9b8f2b0: Cloudflare: an optional `src/worker.ts` adds queue, cron, email and tail handlers and Durable Object, Workflow and entrypoint classes to the Worker next to Fyrqo's `fetch`. The build checks them against `wrangler.jsonc` (Durable Object classes, `triggers.crons`, queue consumers), typegen types Durable Object stubs from the real classes, and islands can't import the file. New `fyrqo/cloudflare` entry point: `platformContext(env, ctx)` gives that code the same `ctx.kv` and `ctx.db` loaders get.
- 9b8f2b0: Cloudflare: the app's own `wrangler.jsonc` drives the deploy (RFC 0003):
  
  - Workers with static assets are the default. `fyrqo build` writes `dist/cloudflare/wrangler.json` (your config, plus `main`, `assets` and the compatibility settings Fyrqo's output needs), `worker/` and `assets/`, and a `.wrangler/deploy/config.json`, so `wrangler deploy` and `wrangler dev` work from the project root with no flags. `cloudflareAdapter({ target: 'pages' })` keeps the Pages layout.
  - An older `compatibility_date` is raised to the date Fyrqo is tested at, with a build note; `nodejs_compat` is added to your flags. Setting `main` or `assets.directory` yourself is a build error.
  - `fyrqo build --cf-env staging` (or `CLOUDFLARE_ENV`, or the `env` option) flattens one Wrangler environment with Wrangler's inheritance rules.
  - New options: `target`, `config`, `env`, `runWorkerFirst` (`false` by default: static files first; `'routes'` runs the Worker first for every route). The Cloudflare defaults live in `@fyrqo/config/defaults`, and the Rust Worker's `worker` crate version comes from there too.
- 9b8f2b0: `ctx.files`: a file store next to `ctx.kv` and `ctx.db`, on R2 (`data.files: { driver: 'r2', binding }`) or a folder (`driver: 'fs'`). ISR pages can live in Workers KV, shared by every isolate: `app.isr.store: { driver: 'cloudflare-kv', binding }`. `CacheStore.set` receives an optional `{ ttl }`.
- 9b8f2b0: `ctx.platform` is typed: it is the new `Platform` interface (exported by `fyrqo` and `fyrqo/server`), empty until an adapter's generated declarations fill it in. Casts written for `unknown` keep compiling. Channel handlers get it too, as `conn.platform`.
- 9b8f2b0: Rust on Cloudflare: `fyrqo sync` writes typed bindings to `.fyrqo/rust/bindings.rs` (include them with `fyrqo_worker::bindings!();`), `ctx.platform.cloudflare()` gives the `worker::Env` (`fyrqo_worker::CloudflarePlatform`), and a `#[fyrqo::export]` function may take `ctx: &fyrqo::Ctx` first to reach the platform (hidden from its TypeScript signature).
- 9b8f2b0: Portable Cloudflare bindings: compiled-to-Rust code may use `ctx.platform.env` vars and secrets and the common KV, D1, R2 and queue calls (other bindings are build errors that say what to do). `ctx.files` works on the Rust runtime (R2 on Workers, a folder on the Rust server), `isr.store: cloudflare-kv` too, and stored files gain `text()` and `json()`.
- 9b8f2b0: Rust on Cloudflare: `#[fyrqo::scheduled]`, `#[fyrqo::queue("name")]` and `#[worker::durable_object]` in the server crate become the Worker's cron and queue handlers and exported classes, `src/worker.ts` is bundled next to the Wasm, and channels run on Durable Objects (WebSocket included) as on the TS runtime.

### Patch Changes

- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
  - @fyrqo/adapter-cloudflare@0.4.0
  - @fyrqo/realtime@0.4.0
  - @fyrqo/server@0.4.0
  - @fyrqo/config@0.4.0
  - @fyrqo/data@0.4.0
  - @fyrqo/router@0.4.0
  - @fyrqo/compiler@0.4.0
  - @fyrqo/adapter-rust@0.4.0
  - @fyrqo/dom@0.4.0
  - @fyrqo/serve@0.4.0
  - @fyrqo/openapi@0.4.0
  - @fyrqo/adapter-bun@0.4.0
  - @fyrqo/api-docs@0.4.0
  - @fyrqo/core@0.4.0
  - @fyrqo/fmt@0.4.0
  - @fyrqo/store@0.4.0

## 0.3.1

### Patch Changes

- d287d7d: Islands hydrate: they adopt the HTML the server sent instead of rendering it again, so entrance animations
  (`@starting-style`, CSS animations) play once, images and custom elements inside are kept, and focus, scroll and
  selection survive. The server marks dynamic children inside islands with `<!--[-->…<!--]-->` (both runtimes); an
  island whose HTML doesn't match is rendered from scratch, with a warning in `fyrqo dev`. Islands also always
  hydrate within a bounded time: idle waits have a timer, and a `client:visible` island whose content has no box
  (`display: none`) no longer waits forever. RFC 0006.
- Updated dependencies [d287d7d]
  - @fyrqo/dom@0.3.1
  - @fyrqo/server@0.3.1
  - @fyrqo/compiler@0.3.1
  - @fyrqo/config@0.3.1
  - @fyrqo/adapter-rust@0.3.1
  - @fyrqo/serve@0.3.1
  - @fyrqo/adapter-bun@0.3.1
  - @fyrqo/realtime@0.3.1
  - @fyrqo/api-docs@0.3.1
  - @fyrqo/core@0.3.1
  - @fyrqo/data@0.3.1
  - @fyrqo/fmt@0.3.1
  - @fyrqo/openapi@0.3.1
  - @fyrqo/router@0.3.1
  - @fyrqo/store@0.3.1

## 0.3.0

### Minor Changes

- 71c7e5d: App icons and PWA from the config (RFC 0002):
  
  - `icon`: one SVG (or a PNG of at least 512×512) gives `favicon.ico`, an SVG favicon, the Apple touch icon, manifest icons (plain and maskable), and Tauri's desktop and mobile icons. Their tags are added to every page, unless `app.head` has its own. Cached between builds.
  - `pwa`: a web app manifest from the config (any member can be passed through), and by default a service worker: build files cached for good, pages network-first with the last copy offline, an optional `fallback` page, a new cache per build. Registered by one inline script that the CSP hashes. No worker in dev.
  - `fyrqo tauri init` and Tauri builds write the icons when `icon` is set, instead of a placeholder.

### Patch Changes

- Updated dependencies [71c7e5d]
  - @fyrqo/config@0.3.0
  - @fyrqo/adapter-rust@0.3.0
  - @fyrqo/dom@0.3.0
  - @fyrqo/serve@0.3.0
  - @fyrqo/server@0.3.0
  - @fyrqo/adapter-bun@0.3.0
  - @fyrqo/realtime@0.3.0
  - @fyrqo/api-docs@0.3.0
  - @fyrqo/compiler@0.3.0
  - @fyrqo/core@0.3.0
  - @fyrqo/data@0.3.0
  - @fyrqo/fmt@0.3.0
  - @fyrqo/openapi@0.3.0
  - @fyrqo/router@0.3.0
  - @fyrqo/store@0.3.0

## 0.2.0

### Minor Changes

- 8a659ca: Response headers and security from the config, the same on every host and both runtimes (RFC 0001):
  
  - `headers`: rules by path (`{ '/*': { 'X-Robots-Tag': 'noindex' } }`, `null` removes) for pages, endpoints and files, and in `_headers` on static hosts.
  - `security`: `X-Content-Type-Options` and `Referrer-Policy` (on by default, as before), and, when asked for, `Strict-Transport-Security`, `X-Frame-Options`, `Cross-Origin-Opener-Policy`, `Permissions-Policy` and a Content Security Policy with the hashes of every inline script Fyrqo writes, computed at build time, so it works for prerendered, rendered, streamed and cached pages alike.
  - Streamed regions end with `<fyrqo-swap>` instead of an inline script each, so a page's inline scripts are the same on every request.
  - Removed: `noTransform` (it also stopped Cloudflare's compression). Write `{ '/*': { 'Cache-Control': '…, no-transform' } }` if you need the header.

### Patch Changes

- Updated dependencies [8a659ca]
  - @fyrqo/config@0.2.0
  - @fyrqo/server@0.2.0
  - @fyrqo/serve@0.2.0
  - @fyrqo/dom@0.2.0
  - @fyrqo/adapter-rust@0.2.0
  - @fyrqo/adapter-bun@0.2.0
  - @fyrqo/realtime@0.2.0
  - @fyrqo/data@0.2.0
  - @fyrqo/router@0.2.0
  - @fyrqo/compiler@0.2.0
  - @fyrqo/openapi@0.2.0
  - @fyrqo/api-docs@0.2.0
  - @fyrqo/core@0.2.0
  - @fyrqo/fmt@0.2.0
  - @fyrqo/store@0.2.0

## 0.1.7

### Patch Changes

- @fyrqo/adapter-bun@0.1.7
  - @fyrqo/adapter-rust@0.1.7
  - @fyrqo/api-docs@0.1.7
  - @fyrqo/compiler@0.1.7
  - @fyrqo/config@0.1.7
  - @fyrqo/core@0.1.7
  - @fyrqo/data@0.1.7
  - @fyrqo/dom@0.1.7
  - @fyrqo/fmt@0.1.7
  - @fyrqo/openapi@0.1.7
  - @fyrqo/realtime@0.1.7
  - @fyrqo/router@0.1.7
  - @fyrqo/serve@0.1.7
  - @fyrqo/server@0.1.7
  - @fyrqo/store@0.1.7

## 0.1.6

### Patch Changes

- @fyrqo/adapter-bun@0.1.6
  - @fyrqo/adapter-rust@0.1.6
  - @fyrqo/api-docs@0.1.6
  - @fyrqo/compiler@0.1.6
  - @fyrqo/config@0.1.6
  - @fyrqo/core@0.1.6
  - @fyrqo/data@0.1.6
  - @fyrqo/dom@0.1.6
  - @fyrqo/fmt@0.1.6
  - @fyrqo/openapi@0.1.6
  - @fyrqo/realtime@0.1.6
  - @fyrqo/router@0.1.6
  - @fyrqo/serve@0.1.6
  - @fyrqo/server@0.1.6
  - @fyrqo/store@0.1.6

## 0.1.5

### Patch Changes

- Updated dependencies [754de3e]
- Updated dependencies [d40d334]
  - @fyrqo/dom@0.1.5
  - @fyrqo/server@0.1.5
  - @fyrqo/adapter-bun@0.1.5
  - @fyrqo/adapter-rust@0.1.5
  - @fyrqo/api-docs@0.1.5
  - @fyrqo/compiler@0.1.5
  - @fyrqo/config@0.1.5
  - @fyrqo/core@0.1.5
  - @fyrqo/data@0.1.5
  - @fyrqo/fmt@0.1.5
  - @fyrqo/openapi@0.1.5
  - @fyrqo/realtime@0.1.5
  - @fyrqo/router@0.1.5
  - @fyrqo/serve@0.1.5
  - @fyrqo/store@0.1.5

## 0.1.4

### Patch Changes

- Updated dependencies [c8d9233]
  - @fyrqo/dom@0.1.4
  - @fyrqo/adapter-bun@0.1.4
  - @fyrqo/adapter-rust@0.1.4
  - @fyrqo/api-docs@0.1.4
  - @fyrqo/compiler@0.1.4
  - @fyrqo/config@0.1.4
  - @fyrqo/core@0.1.4
  - @fyrqo/data@0.1.4
  - @fyrqo/fmt@0.1.4
  - @fyrqo/openapi@0.1.4
  - @fyrqo/realtime@0.1.4
  - @fyrqo/router@0.1.4
  - @fyrqo/serve@0.1.4
  - @fyrqo/server@0.1.4
  - @fyrqo/store@0.1.4

## 0.1.3

### Patch Changes

- Updated dependencies [8a1cb78]
- Updated dependencies [8a1cb78]
- Updated dependencies [8a1cb78]
- Updated dependencies [8a1cb78]
- Updated dependencies [8a1cb78]
- Updated dependencies [8a1cb78]
  - @fyrqo/dom@0.1.3
  - @fyrqo/server@0.1.3
  - @fyrqo/core@0.1.3
  - @fyrqo/compiler@0.1.3
  - @fyrqo/router@0.1.3
  - @fyrqo/store@0.1.3
  - @fyrqo/openapi@0.1.3
  - @fyrqo/realtime@0.1.3
  - @fyrqo/adapter-bun@0.1.3
  - @fyrqo/adapter-rust@0.1.3
  - @fyrqo/api-docs@0.1.3
  - @fyrqo/config@0.1.3
  - @fyrqo/data@0.1.3
  - @fyrqo/fmt@0.1.3
  - @fyrqo/serve@0.1.3

## 0.1.2

### Patch Changes

- f4442ff: TSX accepts any attribute on custom elements (`<pm-button variant="soft">`), and `fyrqo dev`, `fyrqo build` and `fyrqo sync` write `.fyrqo/types/assets.d.ts`, so `import './app.css'` type-checks with TypeScript 6.
- Updated dependencies [f4442ff]
  - @fyrqo/core@0.1.2
  - @fyrqo/dom@0.1.2
  - @fyrqo/router@0.1.2
  - @fyrqo/server@0.1.2
  - @fyrqo/store@0.1.2
  - @fyrqo/compiler@0.1.2
  - @fyrqo/openapi@0.1.2
  - @fyrqo/realtime@0.1.2
  - @fyrqo/adapter-bun@0.1.2
  - @fyrqo/adapter-rust@0.1.2
  - @fyrqo/api-docs@0.1.2
  - @fyrqo/config@0.1.2
  - @fyrqo/data@0.1.2
  - @fyrqo/fmt@0.1.2
  - @fyrqo/serve@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [87cca62]
  - @fyrqo/serve@0.1.1
  - @fyrqo/fmt@0.1.1
  - @fyrqo/data@0.1.1
  - @fyrqo/openapi@0.1.1
  - @fyrqo/api-docs@0.1.1
  - @fyrqo/realtime@0.1.1
  - @fyrqo/adapter-rust@0.1.1
  - @fyrqo/adapter-bun@0.1.1
  - @fyrqo/router@0.1.1
  - @fyrqo/server@0.1.1
  - @fyrqo/compiler@0.1.1
  - @fyrqo/dom@0.1.1
  - @fyrqo/config@0.1.1
  - @fyrqo/core@0.1.1
  - @fyrqo/store@0.1.1

## 0.1.0

### Minor Changes

- First public release: compiled signals with inferred islands, file routing with loaders, actions and endpoints, streaming SSR, prerender and ISR, client-only pages, optional client navigation, global stores with optional persistence, middleware, and adapters for Bun, Node, Deno, Cloudflare, Vercel, Netlify, AWS Lambda and static hosting.

### Patch Changes

- Updated dependencies
  - @fyrqo/adapter-bun@0.1.0
  - @fyrqo/compiler@0.1.0
  - @fyrqo/core@0.1.0
  - @fyrqo/dom@0.1.0
  - @fyrqo/router@0.1.0
  - @fyrqo/server@0.1.0
  - @fyrqo/store@0.1.0
