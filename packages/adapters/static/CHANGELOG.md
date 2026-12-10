# @fyrqo/adapter-static

## 0.6.1

### Patch Changes

- @fyrqo/adapter-utils@0.6.1
  - @fyrqo/router@0.6.1

## 0.6.0

### Minor Changes

- 288d6b7: Link preview images: `og: true` draws a 1200 × 630 PNG for every prerendered page from its title and description (the built-in card or your `src/og.tsx`), and adds the `og:` and `twitter:` tags (RFC 0008).

### Patch Changes

- Updated dependencies [5787166]
  - @fyrqo/adapter-utils@0.6.0
  - @fyrqo/router@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies [2929509]
  - @fyrqo/router@0.5.0
  - @fyrqo/adapter-utils@0.5.0

## 0.4.0

### Patch Changes

- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
  - @fyrqo/router@0.4.0
  - @fyrqo/adapter-utils@0.4.0

## 0.3.1

### Patch Changes

- @fyrqo/adapter-utils@0.3.1
  - @fyrqo/router@0.3.1

## 0.3.0

### Patch Changes

- @fyrqo/adapter-utils@0.3.0
  - @fyrqo/router@0.3.0

## 0.2.0

### Minor Changes

- 8a659ca: Response headers and security from the config, the same on every host and both runtimes (RFC 0001):
  
  - `headers`: rules by path (`{ '/*': { 'X-Robots-Tag': 'noindex' } }`, `null` removes) for pages, endpoints and files, and in `_headers` on static hosts.
  - `security`: `X-Content-Type-Options` and `Referrer-Policy` (on by default, as before), and, when asked for, `Strict-Transport-Security`, `X-Frame-Options`, `Cross-Origin-Opener-Policy`, `Permissions-Policy` and a Content Security Policy with the hashes of every inline script Fyrqo writes, computed at build time, so it works for prerendered, rendered, streamed and cached pages alike.
  - Streamed regions end with `<fyrqo-swap>` instead of an inline script each, so a page's inline scripts are the same on every request.
  - Removed: `noTransform` (it also stopped Cloudflare's compression). Write `{ '/*': { 'Cache-Control': '…, no-transform' } }` if you need the header.

### Patch Changes

- Updated dependencies [8a659ca]
  - @fyrqo/adapter-utils@0.2.0
  - @fyrqo/router@0.2.0

## 0.1.7

### Patch Changes

- 8da02de: `noTransform` marks only pages: Cloudflare does not compress a `no-transform` response, and build files (`/_fyrqo/*`) never get the analytics beacon, so they lost compression for nothing. The docs now say pages are sent uncompressed too, and recommend turning the beacon off in Cloudflare's dashboard instead.
- Updated dependencies [8da02de]
  - @fyrqo/adapter-utils@0.1.7
  - @fyrqo/router@0.1.7

## 0.1.6

### Patch Changes

- 9cc5fb5: An app's own `public/_headers` (security headers, CORS, caching rules) is kept: the static, Cloudflare and Netlify adapters wrote their `_headers` over it. Their rules now come first and the app's after them.
- Updated dependencies [9cc5fb5]
  - @fyrqo/adapter-utils@0.1.6
  - @fyrqo/router@0.1.6

## 0.1.5

### Patch Changes

- @fyrqo/adapter-utils@0.1.5
  - @fyrqo/router@0.1.5

## 0.1.4

### Patch Changes

- @fyrqo/adapter-utils@0.1.4
  - @fyrqo/router@0.1.4

## 0.1.3

### Patch Changes

- 8a1cb78: `noTransform` option for `staticAdapter` and `cloudflareAdapter` (off by default): `no-transform` is added to `Cache-Control` in the `_headers` file (pages still revalidate on every visit; hashed build files stay immutable), and on the pages the Cloudflare worker renders, so Cloudflare serves them as built and injects nothing (its Web Analytics beacon, for one).
- Updated dependencies [8a1cb78]
  - @fyrqo/adapter-utils@0.1.3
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

### Patch Changes

- Updated dependencies
  - @fyrqo/router@0.1.0
