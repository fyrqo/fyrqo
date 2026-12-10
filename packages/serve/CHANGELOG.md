# @fyrqo/serve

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

### Patch Changes

- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
  - @fyrqo/config@0.4.0
  - @fyrqo/spec@0.4.0

## 0.3.1

### Patch Changes

- Updated dependencies [d287d7d]
  - @fyrqo/config@0.3.1
  - @fyrqo/spec@0.3.1

## 0.3.0

### Patch Changes

- Updated dependencies [71c7e5d]
  - @fyrqo/config@0.3.0
  - @fyrqo/spec@0.3.0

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
  - @fyrqo/spec@0.2.0

## 0.1.7

### Patch Changes

- @fyrqo/config@0.1.7
  - @fyrqo/spec@0.1.7

## 0.1.6

### Patch Changes

- @fyrqo/config@0.1.6
  - @fyrqo/spec@0.1.6

## 0.1.5

### Patch Changes

- @fyrqo/config@0.1.5
  - @fyrqo/spec@0.1.5

## 0.1.4

### Patch Changes

- @fyrqo/config@0.1.4
  - @fyrqo/spec@0.1.4

## 0.1.3

### Patch Changes

- @fyrqo/spec@0.1.3
  - @fyrqo/config@0.1.3

## 0.1.2

### Patch Changes

- @fyrqo/spec@0.1.2
  - @fyrqo/config@0.1.2

## 0.1.1

### Patch Changes

- 87cca62: `@fyrqo/serve`: a streamed request body over `limits.bodyBytes` no longer leaves an unhandled promise rejection behind; it gets a clean 413. READMEs for `@fyrqo/serve`, `fmt`, `data`, `openapi`, `api-docs`, `realtime` and `adapter-rust`. First release through trusted publishing (OIDC) with provenance.
- @fyrqo/spec@0.1.1
  - @fyrqo/config@0.1.1
