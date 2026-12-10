# @fyrqo/realtime

## 0.6.1

### Patch Changes

- @fyrqo/router@0.6.1
  - @fyrqo/openapi@0.6.1
  - @fyrqo/spec@0.6.1

## 0.6.0

### Patch Changes

- Updated dependencies [5787166]
  - @fyrqo/spec@0.6.0
  - @fyrqo/router@0.6.0
  - @fyrqo/openapi@0.6.0

## 0.5.0

### Minor Changes

- 2929509: Typed routes (RFC 0004). `fyrqo sync`, `dev` and `build` write `.fyrqo/types/routes.d.ts`, and types take a route id: `PageProps<'/blog/[slug]'>` reads `data` from the page's loader and `form` from its action, `RequestContext<'/blog/[slug]'>` and `LayoutProps<'/blog'>` type `params`. The compiler fails the build when an id doesn't match its file (`routes.checkIds`). `href('/blog/[slug]', { slug }, { search, hash })` from `fyrqo` and `fyrqo/navigation` builds type-checked links, inlined when its arguments are literals. A page or endpoint can `export const search = s.object(…)` to get a parsed, defaulted and typed `ctx.search` / `props.search`; invalid values fall back to their defaults, or answer 400 with `routes.invalidSearch: '400'`. The API client (`createClient`) takes route ids typed from endpoint handlers (`json()` is now typed), and `connect('chat')` is typed from `src/channels`. `fyrqo migrate typed-routes` rewrites generic `PageProps<T>` uses; the generic forms keep working. The starter uses route ids.

### Patch Changes

- Updated dependencies [2929509]
  - @fyrqo/router@0.5.0
  - @fyrqo/spec@0.5.0
  - @fyrqo/openapi@0.5.0

## 0.4.0

### Minor Changes

- 9b8f2b0: Channels on Cloudflare Workers run on Durable Objects, one per room, with WebSocket hibernation: the build adds the `FYRQO_CHANNELS` binding and the `FyrqoChannels` class (declared with `exports`, or a migration when the app uses `migrations`). New client option `connect(name, { room })` joins a room on connect, on every host. `cloudflareAdapter({ realtime: 'isolate' })` keeps the previous behaviour.
- 9b8f2b0: `ctx.platform` is typed: it is the new `Platform` interface (exported by `fyrqo` and `fyrqo/server`), empty until an adapter's generated declarations fill it in. Casts written for `unknown` keep compiling. Channel handlers get it too, as `conn.platform`.

### Patch Changes

- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
  - @fyrqo/router@0.4.0
  - @fyrqo/spec@0.4.0
  - @fyrqo/openapi@0.4.0

## 0.3.1

### Patch Changes

- @fyrqo/openapi@0.3.1
  - @fyrqo/spec@0.3.1

## 0.3.0

### Patch Changes

- @fyrqo/openapi@0.3.0
  - @fyrqo/spec@0.3.0

## 0.2.0

### Patch Changes

- Updated dependencies [8a659ca]
  - @fyrqo/spec@0.2.0
  - @fyrqo/openapi@0.2.0

## 0.1.7

### Patch Changes

- @fyrqo/openapi@0.1.7
  - @fyrqo/spec@0.1.7

## 0.1.6

### Patch Changes

- @fyrqo/openapi@0.1.6
  - @fyrqo/spec@0.1.6

## 0.1.5

### Patch Changes

- @fyrqo/openapi@0.1.5
  - @fyrqo/spec@0.1.5

## 0.1.4

### Patch Changes

- @fyrqo/openapi@0.1.4
  - @fyrqo/spec@0.1.4

## 0.1.3

### Patch Changes

- @fyrqo/openapi@0.1.3
  - @fyrqo/spec@0.1.3

## 0.1.2

### Patch Changes

- @fyrqo/openapi@0.1.2
  - @fyrqo/spec@0.1.2

## 0.1.1

### Patch Changes

- 87cca62: `@fyrqo/serve`: a streamed request body over `limits.bodyBytes` no longer leaves an unhandled promise rejection behind; it gets a clean 413. READMEs for `@fyrqo/serve`, `fmt`, `data`, `openapi`, `api-docs`, `realtime` and `adapter-rust`. First release through trusted publishing (OIDC) with provenance.
- Updated dependencies [87cca62]
  - @fyrqo/openapi@0.1.1
  - @fyrqo/spec@0.1.1
