# @fyrqo/router

## 0.6.1

### Patch Changes

- @fyrqo/data@0.6.1
  - @fyrqo/core@0.6.1

## 0.6.0

### Patch Changes

- Updated dependencies [5787166]
  - @fyrqo/core@0.6.0
  - @fyrqo/data@0.6.0

## 0.5.0

### Minor Changes

- 2929509: Typed routes (RFC 0004). `fyrqo sync`, `dev` and `build` write `.fyrqo/types/routes.d.ts`, and types take a route id: `PageProps<'/blog/[slug]'>` reads `data` from the page's loader and `form` from its action, `RequestContext<'/blog/[slug]'>` and `LayoutProps<'/blog'>` type `params`. The compiler fails the build when an id doesn't match its file (`routes.checkIds`). `href('/blog/[slug]', { slug }, { search, hash })` from `fyrqo` and `fyrqo/navigation` builds type-checked links, inlined when its arguments are literals. A page or endpoint can `export const search = s.object(…)` to get a parsed, defaulted and typed `ctx.search` / `props.search`; invalid values fall back to their defaults, or answer 400 with `routes.invalidSearch: '400'`. The API client (`createClient`) takes route ids typed from endpoint handlers (`json()` is now typed), and `connect('chat')` is typed from `src/channels`. `fyrqo migrate typed-routes` rewrites generic `PageProps<T>` uses; the generic forms keep working. The starter uses route ids.

### Patch Changes

- @fyrqo/data@0.5.0
  - @fyrqo/core@0.5.0

## 0.4.0

### Minor Changes

- 9b8f2b0: `ctx.files`: a file store next to `ctx.kv` and `ctx.db`, on R2 (`data.files: { driver: 'r2', binding }`) or a folder (`driver: 'fs'`). ISR pages can live in Workers KV, shared by every isolate: `app.isr.store: { driver: 'cloudflare-kv', binding }`. `CacheStore.set` receives an optional `{ ttl }`.
- 9b8f2b0: `ctx.platform` is typed: it is the new `Platform` interface (exported by `fyrqo` and `fyrqo/server`), empty until an adapter's generated declarations fill it in. Casts written for `unknown` keep compiling. Channel handlers get it too, as `conn.platform`.

### Patch Changes

- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
  - @fyrqo/data@0.4.0
  - @fyrqo/core@0.4.0

## 0.3.1

### Patch Changes

- @fyrqo/core@0.3.1
  - @fyrqo/data@0.3.1

## 0.3.0

### Patch Changes

- @fyrqo/core@0.3.0
  - @fyrqo/data@0.3.0

## 0.2.0

### Patch Changes

- @fyrqo/data@0.2.0
  - @fyrqo/core@0.2.0

## 0.1.7

### Patch Changes

- @fyrqo/core@0.1.7
  - @fyrqo/data@0.1.7

## 0.1.6

### Patch Changes

- @fyrqo/core@0.1.6
  - @fyrqo/data@0.1.6

## 0.1.5

### Patch Changes

- @fyrqo/core@0.1.5
  - @fyrqo/data@0.1.5

## 0.1.4

### Patch Changes

- @fyrqo/core@0.1.4
  - @fyrqo/data@0.1.4

## 0.1.3

### Patch Changes

- Updated dependencies [8a1cb78]
  - @fyrqo/core@0.1.3
  - @fyrqo/data@0.1.3

## 0.1.2

### Patch Changes

- Updated dependencies [f4442ff]
  - @fyrqo/core@0.1.2
  - @fyrqo/data@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [87cca62]
  - @fyrqo/data@0.1.1
  - @fyrqo/core@0.1.1

## 0.1.0

### Minor Changes

- First public release: compiled signals with inferred islands, file routing with loaders, actions and endpoints, streaming SSR, prerender and ISR, client-only pages, optional client navigation, global stores with optional persistence, middleware, and adapters for Bun, Node, Deno, Cloudflare, Vercel, Netlify, AWS Lambda and static hosting.

### Patch Changes

- Updated dependencies
  - @fyrqo/core@0.1.0
