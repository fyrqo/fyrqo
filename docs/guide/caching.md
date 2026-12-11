---
title: Caching & compression
description: Immutable hashed assets, configurable HTML caching, brotli and gzip compression in self-hosted adapters.
section: Performance
order: 3
---

# Caching & compression

## Assets

Everything under `/_fyrqo/` (island chunks, CSS, fonts, images referenced from CSS, and the images [`<Image>`](/docs/images) encodes under `/_fyrqo/img/`) has a content hash in its name and is served with:

```bash
Cache-Control: public, max-age=31536000, immutable
```

`/_fyrqo/` is the default of [`assetsPrefix`](/docs/project-structure#where-the-build-files-are-served). An app that sets another gets the same header there.

Deploys never invalidate unchanged files.

## HTML

Pages default to `Cache-Control: no-cache` (always revalidated). Set it per page:

```ts
export const cache = 'public, max-age=0, s-maxage=300, stale-while-revalidate=86400'
```

or per request from a loader with `setHeader('cache-control', …)`.

### ETag and 304

Every page and `json()` response gets a weak `ETag` from its content, and static files one from their size and date. When the browser revalidates (`If-None-Match`) and nothing changed, the answer is an empty `304 Not Modified`, so revalidating costs a few hundred bytes instead of the whole page. Pages marked `no-store`, errors and streamed responses don't get one. `HEAD` requests get the headers without a body on every runtime.

To send neither the header nor the 304: `app.etag: false` for pages and `json()` responses (no hash of the body is
taken then), and `server.static.etag: false` with `server.static.lastModified: false` for static files.

## Compression

| Adapter | Compression |
| --- | --- |
| `bun`, `node` | brotli (or gzip) for text responses, negotiated with `Accept-Encoding` |
| `static`, `cloudflare`, `vercel`, `netlify` | compressed by the host's CDN |
| `deno`, `aws-lambda` | handled by the platform or its CDN |

The static adapter also writes a `_headers` file (Cloudflare Pages, Netlify) that marks `/_fyrqo/*` as immutable.

## Cached pages (ISR)

`export const revalidate = 60` keeps a rendered copy on the server and refreshes it in the background, with an `x-fyrqo-cache: HIT | STALE | MISS` header. `isr.serveStale: false` renders a fresh copy for the request instead of serving the expired one. See [Rendering modes](/docs/rendering#isr-incremental-regeneration).

The copy is shared, so it is rendered without the visitor: the stored render sees the URL (host, path, query string), the route's params, the typed query and the locale, and neither cookies, other request headers nor the `ctx.locals` the hooks filled. A response that is not `200`, sets a cookie or is `private` or `no-store` is not stored. Hooks take a single request out of the cache by calling `ctx.setHeader('cache-control', 'private')` (or `no-store`), or by setting a cookie, before `resolve(ctx)`: the decision is made before the cache is read. See [what a cached page is made from](/docs/rendering#isr-incremental-regeneration).
