# @fyrqo/router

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
