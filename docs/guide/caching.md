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

Pages default to `Cache-Control: no-cache` (always revalidated). A page or `GET` endpoint sets its own with `export const cache`: a string, the directives as an object, or `false` for `no-store`:

```ts
export const cache = 'public, max-age=0, s-maxage=300, stale-while-revalidate=86400'
export const cache = { public: true, maxAge: 0, sMaxAge: 300, staleWhileRevalidate: 86_400 }
export const cache = false // no-store
```

or per request from a loader with `setHeader('cache-control', …)`, which wins. See [The header](/docs/rendering#the-header-cache).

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

## Cached routes: `revalidate`

`export const revalidate = 60` on a page or `GET` endpoint keeps a rendered copy on the server and refreshes it, with an `x-fyrqo-cache: HIT | STALE | MISS` header and a `Cache-Control` that tells CDNs the same rules (`cache` replaces it). `{ after, every, stale, tags }` says when it goes stale, refreshes it on a timer, how long a stale copy may still be served (`stale: false`: never), and the names `revalidateTag()` drops it by. With `prerender` too, the build renders the first copy. See [Cached and refreshed](/docs/rendering#cached-and-refreshed-revalidate).

The copy is shared, so it is rendered without the visitor: the stored render sees the URL (host, path, query string), the route's params, the typed query and the locale, and neither cookies, other request headers nor the `ctx.locals` the hooks filled. A response that is not `200`, sets a cookie or is `private` or `no-store` is never stored. Hooks take a single request out of the cache by calling `ctx.setHeader('cache-control', 'private')` (or `no-store`), or by setting a cookie, before `resolve(ctx)`: the decision is made before the cache is read. See [what a cached copy is made from](/docs/rendering#what-a-cached-copy-is-made-from).
