# @fyrqo/compiler

## 0.4.0

### Minor Changes

- 9b8f2b0: Portable Cloudflare bindings: compiled-to-Rust code may use `ctx.platform.env` vars and secrets and the common KV, D1, R2 and queue calls (other bindings are build errors that say what to do). `ctx.files` works on the Rust runtime (R2 on Workers, a folder on the Rust server), `isr.store: cloudflare-kv` too, and stored files gain `text()` and `json()`.

### Patch Changes

- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
  - @fyrqo/router@0.4.0

## 0.3.1

### Patch Changes

- d287d7d: Islands hydrate: they adopt the HTML the server sent instead of rendering it again, so entrance animations
  (`@starting-style`, CSS animations) play once, images and custom elements inside are kept, and focus, scroll and
  selection survive. The server marks dynamic children inside islands with `<!--[-->…<!--]-->` (both runtimes); an
  island whose HTML doesn't match is rendered from scratch, with a warning in `fyrqo dev`. Islands also always
  hydrate within a bounded time: idle waits have a timer, and a `client:visible` island whose content has no box
  (`display: none`) no longer waits forever. RFC 0006.
- @fyrqo/router@0.3.1

## 0.3.0

### Patch Changes

- @fyrqo/router@0.3.0

## 0.2.0

### Patch Changes

- @fyrqo/router@0.2.0

## 0.1.7

### Patch Changes

- @fyrqo/router@0.1.7

## 0.1.6

### Patch Changes

- @fyrqo/router@0.1.6

## 0.1.5

### Patch Changes

- @fyrqo/router@0.1.5

## 0.1.4

### Patch Changes

- @fyrqo/router@0.1.4

## 0.1.3

### Patch Changes

- 8a1cb78: A `<select value={x}>` whose options are a dynamic list now shows `x` chosen: its props are set once the options are in, where the value used to be set first and lost.
- @fyrqo/router@0.1.3

## 0.1.2

### Patch Changes

- @fyrqo/router@0.1.2

## 0.1.1

### Patch Changes

- @fyrqo/router@0.1.1

## 0.1.0

### Minor Changes

- First public release: compiled signals with inferred islands, file routing with loaders, actions and endpoints, streaming SSR, prerender and ISR, client-only pages, optional client navigation, global stores with optional persistence, middleware, and adapters for Bun, Node, Deno, Cloudflare, Vercel, Netlify, AWS Lambda and static hosting.
