# @fyrqo/adapter-utils

## 0.6.1

### Patch Changes

- Updated dependencies [a8cd6da]
  - @fyrqo/config@0.6.1

## 0.6.0

### Minor Changes

- 5787166: Responsive images (RFC 0005). `import hero from './hero.jpg'` gives an `ImageSource`, and `<Image src={hero} alt="…" sizes="…" />` from `fyrqo/image` renders a `<picture>` with AVIF and WebP sources and a fallback in the image's own format, `srcset` at `images.widths` (never upscaled) or at `1x`/`2x` for a fixed `width`, `width`/`height` against layout shift, `loading="lazy" decoding="async"` with `sizes="auto, …"`, and `fetchpriority="high"` on the first large image of each page (or the one marked `priority`). The build encodes with the Squoosh codecs (jSquash, WebAssembly, build time only) in a worker pool (`images.jobs`), caches by content in `.fyrqo/cache/images` and serves the files as immutable under `/_fyrqo/img/`; `fyrqo dev` encodes on demand. Files under `public/` listed in `images.public` are looked up by path, and other strings can go through a runtime loader (`'vercel'`, `'netlify'` or a URL template; the Vercel adapter writes the matching `images` config). The Rust runtime renders the same markup byte for byte. Image imports are now `ImageSource` objects (they were file URLs).

### Patch Changes

- Updated dependencies [5787166]
- Updated dependencies [288d6b7]
  - @fyrqo/config@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies [2929509]
  - @fyrqo/config@0.5.0

## 0.4.0

### Patch Changes

- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
  - @fyrqo/config@0.4.0

## 0.3.1

### Patch Changes

- Updated dependencies [d287d7d]
  - @fyrqo/config@0.3.1

## 0.3.0

### Patch Changes

- Updated dependencies [71c7e5d]
  - @fyrqo/config@0.3.0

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
