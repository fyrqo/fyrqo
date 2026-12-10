# @fyrqo/data

## 0.6.1

### Patch Changes

- Updated dependencies [a8cd6da]
  - @fyrqo/config@0.6.1
  - @fyrqo/spec@0.6.1

## 0.6.0

### Patch Changes

- Updated dependencies [5787166]
- Updated dependencies [288d6b7]
  - @fyrqo/config@0.6.0
  - @fyrqo/spec@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies [2929509]
  - @fyrqo/config@0.5.0
  - @fyrqo/spec@0.5.0

## 0.4.0

### Minor Changes

- 9b8f2b0: `ctx.files`: a file store next to `ctx.kv` and `ctx.db`, on R2 (`data.files: { driver: 'r2', binding }`) or a folder (`driver: 'fs'`). ISR pages can live in Workers KV, shared by every isolate: `app.isr.store: { driver: 'cloudflare-kv', binding }`. `CacheStore.set` receives an optional `{ ttl }`.
- 9b8f2b0: Portable Cloudflare bindings: compiled-to-Rust code may use `ctx.platform.env` vars and secrets and the common KV, D1, R2 and queue calls (other bindings are build errors that say what to do). `ctx.files` works on the Rust runtime (R2 on Workers, a folder on the Rust server), `isr.store: cloudflare-kv` too, and stored files gain `text()` and `json()`.

### Patch Changes

- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
  - @fyrqo/config@0.4.0
  - @fyrqo/spec@0.4.0

## 0.3.1

### Patch Changes

- @fyrqo/spec@0.3.1

## 0.3.0

### Patch Changes

- @fyrqo/spec@0.3.0

## 0.2.0

### Patch Changes

- Updated dependencies [8a659ca]
  - @fyrqo/spec@0.2.0

## 0.1.7

### Patch Changes

- @fyrqo/spec@0.1.7

## 0.1.6

### Patch Changes

- @fyrqo/spec@0.1.6

## 0.1.5

### Patch Changes

- @fyrqo/spec@0.1.5

## 0.1.4

### Patch Changes

- @fyrqo/spec@0.1.4

## 0.1.3

### Patch Changes

- @fyrqo/spec@0.1.3

## 0.1.2

### Patch Changes

- @fyrqo/spec@0.1.2

## 0.1.1

### Patch Changes

- 87cca62: `@fyrqo/serve`: a streamed request body over `limits.bodyBytes` no longer leaves an unhandled promise rejection behind; it gets a clean 413. READMEs for `@fyrqo/serve`, `fmt`, `data`, `openapi`, `api-docs`, `realtime` and `adapter-rust`. First release through trusted publishing (OIDC) with provenance.
- @fyrqo/spec@0.1.1
