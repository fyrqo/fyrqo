# @fyrqo/core

## 0.1.2

### Patch Changes

- f4442ff: TSX accepts any attribute on custom elements (`<pm-button variant="soft">`), and `fyrqo dev`, `fyrqo build` and `fyrqo sync` write `.fyrqo/types/assets.d.ts`, so `import './app.css'` type-checks with TypeScript 6.

## 0.1.1

No changes in this release.

## 0.1.0

### Minor Changes

- First public release: compiled signals with inferred islands, file routing with loaders, actions and endpoints, streaming SSR, prerender and ISR, client-only pages, optional client navigation, global stores with optional persistence, middleware, and adapters for Bun, Node, Deno, Cloudflare, Vercel, Netlify, AWS Lambda and static hosting.
