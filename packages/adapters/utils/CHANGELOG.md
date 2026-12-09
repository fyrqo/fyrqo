# @fyrqo/adapter-utils

## 0.1.7

### Patch Changes

- 8da02de: `noTransform` marks only pages: Cloudflare does not compress a `no-transform` response, and build files (`/_fyrqo/*`) never get the analytics beacon, so they lost compression for nothing. The docs now say pages are sent uncompressed too, and recommend turning the beacon off in Cloudflare's dashboard instead.

## 0.1.6

### Patch Changes

- 9cc5fb5: An app's own `public/_headers` (security headers, CORS, caching rules) is kept: the static, Cloudflare and Netlify adapters wrote their `_headers` over it. Their rules now come first and the app's after them.

## 0.1.5

No changes in this release.

## 0.1.4

No changes in this release.

## 0.1.3

### Patch Changes

- 8a1cb78: `noTransform` option for `staticAdapter` and `cloudflareAdapter` (off by default): `no-transform` is added to `Cache-Control` in the `_headers` file (pages still revalidate on every visit; hashed build files stay immutable), and on the pages the Cloudflare worker renders, so Cloudflare serves them as built and injects nothing (its Web Analytics beacon, for one).

## 0.1.2

No changes in this release.

## 0.1.1

No changes in this release.

## 0.1.0

### Minor Changes

- First public release: compiled signals with inferred islands, file routing with loaders, actions and endpoints, streaming SSR, prerender and ISR, client-only pages, optional client navigation, global stores with optional persistence, middleware, and adapters for Bun, Node, Deno, Cloudflare, Vercel, Netlify, AWS Lambda and static hosting.
