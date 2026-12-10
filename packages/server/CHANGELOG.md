# @fyrqo/server

## 0.6.1

### Patch Changes

- Updated dependencies [a8cd6da]
  - @fyrqo/config@0.6.1
  - @fyrqo/data@0.6.1
  - @fyrqo/router@0.6.1
  - @fyrqo/realtime@0.6.1
  - @fyrqo/spec@0.6.1
  - @fyrqo/core@0.6.1

## 0.6.0

### Minor Changes

- 5787166: Responsive images (RFC 0005). `import hero from './hero.jpg'` gives an `ImageSource`, and `<Image src={hero} alt="…" sizes="…" />` from `fyrqo/image` renders a `<picture>` with AVIF and WebP sources and a fallback in the image's own format, `srcset` at `images.widths` (never upscaled) or at `1x`/`2x` for a fixed `width`, `width`/`height` against layout shift, `loading="lazy" decoding="async"` with `sizes="auto, …"`, and `fetchpriority="high"` on the first large image of each page (or the one marked `priority`). The build encodes with the Squoosh codecs (jSquash, WebAssembly, build time only) in a worker pool (`images.jobs`), caches by content in `.fyrqo/cache/images` and serves the files as immutable under `/_fyrqo/img/`; `fyrqo dev` encodes on demand. Files under `public/` listed in `images.public` are looked up by path, and other strings can go through a runtime loader (`'vercel'`, `'netlify'` or a URL template; the Vercel adapter writes the matching `images` config). The Rust runtime renders the same markup byte for byte. Image imports are now `ImageSource` objects (they were file URLs).

### Patch Changes

- Updated dependencies [5787166]
- Updated dependencies [288d6b7]
  - @fyrqo/config@0.6.0
  - @fyrqo/core@0.6.0
  - @fyrqo/spec@0.6.0
  - @fyrqo/data@0.6.0
  - @fyrqo/router@0.6.0
  - @fyrqo/realtime@0.6.0

## 0.5.0

### Minor Changes

- 2929509: Typed routes (RFC 0004). `fyrqo sync`, `dev` and `build` write `.fyrqo/types/routes.d.ts`, and types take a route id: `PageProps<'/blog/[slug]'>` reads `data` from the page's loader and `form` from its action, `RequestContext<'/blog/[slug]'>` and `LayoutProps<'/blog'>` type `params`. The compiler fails the build when an id doesn't match its file (`routes.checkIds`). `href('/blog/[slug]', { slug }, { search, hash })` from `fyrqo` and `fyrqo/navigation` builds type-checked links, inlined when its arguments are literals. A page or endpoint can `export const search = s.object(…)` to get a parsed, defaulted and typed `ctx.search` / `props.search`; invalid values fall back to their defaults, or answer 400 with `routes.invalidSearch: '400'`. The API client (`createClient`) takes route ids typed from endpoint handlers (`json()` is now typed), and `connect('chat')` is typed from `src/channels`. `fyrqo migrate typed-routes` rewrites generic `PageProps<T>` uses; the generic forms keep working. The starter uses route ids.

### Patch Changes

- Updated dependencies [2929509]
  - @fyrqo/router@0.5.0
  - @fyrqo/config@0.5.0
  - @fyrqo/spec@0.5.0
  - @fyrqo/realtime@0.5.0
  - @fyrqo/data@0.5.0
  - @fyrqo/core@0.5.0

## 0.4.0

### Minor Changes

- 9b8f2b0: Channels on Cloudflare Workers run on Durable Objects, one per room, with WebSocket hibernation: the build adds the `FYRQO_CHANNELS` binding and the `FyrqoChannels` class (declared with `exports`, or a migration when the app uses `migrations`). New client option `connect(name, { room })` joins a room on connect, on every host. `cloudflareAdapter({ realtime: 'isolate' })` keeps the previous behaviour.
- 9b8f2b0: `ctx.files`: a file store next to `ctx.kv` and `ctx.db`, on R2 (`data.files: { driver: 'r2', binding }`) or a folder (`driver: 'fs'`). ISR pages can live in Workers KV, shared by every isolate: `app.isr.store: { driver: 'cloudflare-kv', binding }`. `CacheStore.set` receives an optional `{ ttl }`.
- 9b8f2b0: `ctx.platform` is typed: it is the new `Platform` interface (exported by `fyrqo` and `fyrqo/server`), empty until an adapter's generated declarations fill it in. Casts written for `unknown` keep compiling. Channel handlers get it too, as `conn.platform`.

### Patch Changes

- 9b8f2b0: A WebSocket upgrade (a 101 response, with `webSocket` on Workers) returned or thrown from a hook, action or channel now passes through header rules, CORS and hook headers untouched instead of being copied, which lost its socket.
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
  - @fyrqo/realtime@0.4.0
  - @fyrqo/config@0.4.0
  - @fyrqo/data@0.4.0
  - @fyrqo/router@0.4.0
  - @fyrqo/spec@0.4.0
  - @fyrqo/core@0.4.0

## 0.3.1

### Patch Changes

- d287d7d: Islands hydrate: they adopt the HTML the server sent instead of rendering it again, so entrance animations
  (`@starting-style`, CSS animations) play once, images and custom elements inside are kept, and focus, scroll and
  selection survive. The server marks dynamic children inside islands with `<!--[-->…<!--]-->` (both runtimes); an
  island whose HTML doesn't match is rendered from scratch, with a warning in `fyrqo dev`. Islands also always
  hydrate within a bounded time: idle waits have a timer, and a `client:visible` island whose content has no box
  (`display: none`) no longer waits forever. RFC 0006.
- Updated dependencies [d287d7d]
  - @fyrqo/config@0.3.1
  - @fyrqo/realtime@0.3.1
  - @fyrqo/core@0.3.1
  - @fyrqo/data@0.3.1
  - @fyrqo/router@0.3.1
  - @fyrqo/spec@0.3.1

## 0.3.0

### Patch Changes

- Updated dependencies [71c7e5d]
  - @fyrqo/config@0.3.0
  - @fyrqo/realtime@0.3.0
  - @fyrqo/core@0.3.0
  - @fyrqo/data@0.3.0
  - @fyrqo/router@0.3.0
  - @fyrqo/spec@0.3.0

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
  - @fyrqo/spec@0.2.0
  - @fyrqo/realtime@0.2.0
  - @fyrqo/data@0.2.0
  - @fyrqo/router@0.2.0
  - @fyrqo/core@0.2.0

## 0.1.7

### Patch Changes

- @fyrqo/config@0.1.7
  - @fyrqo/core@0.1.7
  - @fyrqo/data@0.1.7
  - @fyrqo/realtime@0.1.7
  - @fyrqo/router@0.1.7
  - @fyrqo/spec@0.1.7

## 0.1.6

### Patch Changes

- @fyrqo/config@0.1.6
  - @fyrqo/core@0.1.6
  - @fyrqo/data@0.1.6
  - @fyrqo/realtime@0.1.6
  - @fyrqo/router@0.1.6
  - @fyrqo/spec@0.1.6

## 0.1.5

### Patch Changes

- d40d334: In dev, a function nested inside an island prop (`data.pattern.behavior`) is named in a warning: JSON leaves it out, so it was `undefined` in the browser without a word. Functions passed directly as props were already reported.
- @fyrqo/config@0.1.5
  - @fyrqo/core@0.1.5
  - @fyrqo/data@0.1.5
  - @fyrqo/realtime@0.1.5
  - @fyrqo/router@0.1.5
  - @fyrqo/spec@0.1.5

## 0.1.4

### Patch Changes

- @fyrqo/config@0.1.4
  - @fyrqo/core@0.1.4
  - @fyrqo/data@0.1.4
  - @fyrqo/realtime@0.1.4
  - @fyrqo/router@0.1.4
  - @fyrqo/spec@0.1.4

## 0.1.3

### Patch Changes

- 8a1cb78: Boolean ARIA attributes are written as `"true"` and `"false"`, on the server and in the browser: `aria-pressed={false}` is a toggle that is off, where it used to drop the attribute (no toggle at all) and `true` gave an empty value.
- 8a1cb78: An object or array given to a custom element is set as its property (`<pm-chart data={rows}>`, `<pm-theme-settings controller={controller}>`), as in Svelte and React 19; strings, numbers and booleans stay attributes. Server rendering leaves such values out of the HTML instead of writing `[object Object]`.
- 8a1cb78: A page that is itself an island (`+page.tsx`, `+error.tsx`, `+404.tsx`) comes to life at load, with a `modulepreload`, as `client:load`: it is the page's content and on screen from the start, where it used to wait for idle time and replace the server HTML after the page was ready.
- Updated dependencies [8a1cb78]
  - @fyrqo/core@0.1.3
  - @fyrqo/router@0.1.3
  - @fyrqo/realtime@0.1.3
  - @fyrqo/spec@0.1.3
  - @fyrqo/config@0.1.3
  - @fyrqo/data@0.1.3

## 0.1.2

### Patch Changes

- Updated dependencies [f4442ff]
  - @fyrqo/core@0.1.2
  - @fyrqo/router@0.1.2
  - @fyrqo/realtime@0.1.2
  - @fyrqo/spec@0.1.2
  - @fyrqo/config@0.1.2
  - @fyrqo/data@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [87cca62]
  - @fyrqo/data@0.1.1
  - @fyrqo/realtime@0.1.1
  - @fyrqo/router@0.1.1
  - @fyrqo/spec@0.1.1
  - @fyrqo/config@0.1.1
  - @fyrqo/core@0.1.1

## 0.1.0

### Minor Changes

- First public release: compiled signals with inferred islands, file routing with loaders, actions and endpoints, streaming SSR, prerender and ISR, client-only pages, optional client navigation, global stores with optional persistence, middleware, and adapters for Bun, Node, Deno, Cloudflare, Vercel, Netlify, AWS Lambda and static hosting.

### Patch Changes

- Updated dependencies
  - @fyrqo/core@0.1.0
  - @fyrqo/router@0.1.0
