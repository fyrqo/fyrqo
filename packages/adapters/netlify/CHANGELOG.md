# @fyrqo/adapter-netlify

## 0.1.7

### Patch Changes

- Updated dependencies [8da02de]
  - @fyrqo/adapter-utils@0.1.7

## 0.1.6

### Patch Changes

- 9cc5fb5: An app's own `public/_headers` (security headers, CORS, caching rules) is kept: the static, Cloudflare and Netlify adapters wrote their `_headers` over it. Their rules now come first and the app's after them.
- Updated dependencies [9cc5fb5]
  - @fyrqo/adapter-utils@0.1.6

## 0.1.5

### Patch Changes

- @fyrqo/adapter-utils@0.1.5

## 0.1.4

### Patch Changes

- @fyrqo/adapter-utils@0.1.4

## 0.1.3

### Patch Changes

- Updated dependencies [8a1cb78]
  - @fyrqo/adapter-utils@0.1.3

## 0.1.2

### Patch Changes

- @fyrqo/adapter-utils@0.1.2

## 0.1.1

### Patch Changes

- @fyrqo/adapter-utils@0.1.1

## 0.1.0

### Minor Changes

- First public release: compiled signals with inferred islands, file routing with loaders, actions and endpoints, streaming SSR, prerender and ISR, client-only pages, optional client navigation, global stores with optional persistence, middleware, and adapters for Bun, Node, Deno, Cloudflare, Vercel, Netlify, AWS Lambda and static hosting.

### Patch Changes

- Updated dependencies
  - @fyrqo/adapter-utils@0.1.0
