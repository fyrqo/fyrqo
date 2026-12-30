---
title: Caching & compression
description: Immutable hashed assets, configurable HTML caching, brotli and gzip compression in self-hosted adapters.
section: Performance
order: 3
---

# Caching & compression

## Assets

Everything under `/_fyrqo/` (island chunks, CSS, fonts, images referenced from CSS, and the images [`<Image>`](/docs/images) encodes under `/_fyrqo/img/`) has a content hash in its name and is served with:

```http
Cache-Control: public, max-age=31536000, immutable
```

`/_fyrqo/` is the default of [`assetsPrefix`](/docs/project-structure#where-the-build-files-are-served). An app that sets another gets the same header there.

Deploys never invalidate unchanged files.

## HTML

Pages default to `Cache-Control: no-cache` (always revalidated), or to `private, no-cache` when they were [made for one visitor](/docs/rendering#the-header-cache). A page or `GET` endpoint sets its own with `export const cache`: a string, the directives as an object, or `false` for `no-store`:

```ts
export const cache = 'public, max-age=0, s-maxage=300, stale-while-revalidate=86400'

// To use an alternative, replace the export above.
// export const cache = { public: true, maxAge: 0, sMaxAge: 300, staleWhileRevalidate: 86_400 }
// export const cache = false // no-store
```

or per request from a loader with `setHeader('cache-control', …)`, which wins. See [The header](/docs/rendering#the-header-cache).

### ETag and 304

`ETag`s are off unless the config asks: a CDN in front often makes its own, and hashing every body costs CPU.

```ts
import { defineConfig } from 'fyrqo/config'
import { etag } from 'fyrqo/plugins'

export default defineConfig({
  plugins: [etag()], // pages and json() responses
  server: { static: { etag: true } }, // static files, from their size and date
})
```

With the [`etag()` plugin](/docs/plugins#built-in-plugins) (`app.etag: true` before), every page and `json()` response gets a weak `ETag` from its content. When the browser revalidates (`If-None-Match`) and nothing changed, the answer is an empty `304 Not Modified`, so revalidating costs a few hundred bytes instead of the whole page. Pages marked `no-store`, errors and streamed responses don't get one. Without it, no hash of the body is taken and `If-None-Match` is not answered. `HEAD` requests get the headers without a body on every runtime.

Static files get `Last-Modified` either way, with a 304 for `If-Modified-Since`; `server.static.lastModified: false`
turns that off.

Fyrqo's own servers read static files from the local disk: keep a folder on a network disk behind your CDN or a cache.
A file that you replace while the server runs is sent with its own date and length.

## Compression

Fyrqo's own servers (`fyrqo/serve`, the Rust server and the server in Duoryn) compress only when the config asks, since a reverse proxy or
CDN in front usually does it already:

```ts
import { defineConfig } from 'fyrqo/config'
import { compression } from 'fyrqo/plugins'

export default defineConfig({
  plugins: [compression()], // or settings: compression({ encodings: ['br', 'gzip'], minBytes: 512, … })
})
```

The [`compression()` plugin](/docs/plugins#built-in-plugins) was `server.compression`. Without it, no server
has the compression code.

| Adapter | Compression |
| --- | --- |
| `bun`, `node`, `deno`, `rust`, and `runtime: 'duoryn'` | `compression()` negotiates Brotli and gzip on the server |
| `static`, `cloudflare`, `vercel`, `netlify` | compressed by the host's CDN |
| `aws-lambda` | configured on the gateway or CDN |

The highest accepted client quality wins. Server order breaks ties, with Brotli first by default.
A higher explicit `identity` preference keeps the body uncompressed. The server skips already encoded
responses, byte ranges, and requests or responses with `Cache-Control: no-transform`. Buffered responses
under 512 bytes are skipped by default.
Static preview enables compression unless explicitly disabled. A deployed CDN or gateway controls its
own settings, so check the final URL as well as the origin.

**Copies in memory.** Each file is compressed once, and the copy is kept: a hashed one (`/_fyrqo/…`) at the `static`
quality, and one of `public/` or a prerendered page at the `dynamic` quality. A file that is replaced gets a new copy.
The query is not part of a file's name: `app.js?v=1` and `app.js?v=2` are one copy. `cacheEntries` sets how many copies
are kept (1,000). Together they take about 64 MB at most, or 64 KB for each entry when you allow more than 1,000. A new copy
takes the place of the oldest ones. With `cacheEntries: 0` no copy is kept, and every answer has the `dynamic` quality.
Copies are made beside the requests: whoever asks for a file first waits one second at most for its copy, and then gets
the file at the `dynamic` quality. A file over 32 MB is compressed as it is sent.

The Rust server also keeps copies of pages that are the same
for many visitors, with limits of the same size: by default both together take about 128 MB at most. A server in
[Duoryn](/docs/duoryn#a-server-in-duoryn) finds the copies of files in its temporary folder and sends them itself.

For a text endpoint larger than the threshold, request both encodings and compare the decoded bodies.
Look for `Content-Encoding: br` and then `Content-Encoding: gzip`, with `Vary: Accept-Encoding`.
Use a curl build that supports Brotli and replace the URL with your endpoint.

```sh
dir=$(mktemp -d)
curl --compressed -sS -D - -H 'Accept-Encoding: br' http://localhost:3978/ -o "$dir/page.br.txt"
curl --compressed -sS -D - -H 'Accept-Encoding: gzip' http://localhost:3978/ -o "$dir/page.gz.txt"
cmp "$dir/page.br.txt" "$dir/page.gz.txt"
```

The static adapter also writes a `_headers` file (Cloudflare Pages, Netlify) that marks `/_fyrqo/*` as immutable.

## Cached routes: `revalidate`

`export const revalidate = 60` on a page or `GET` endpoint keeps a rendered copy on the server and refreshes it, with an `x-fyrqo-cache: HIT | STALE | MISS` header and a `Cache-Control` that tells CDNs the same rules (`cache` replaces it). `{ after, every, stale, tags }` says when it goes stale, refreshes it on a timer, how long a stale copy may still be served (`stale: false`: never), and the names `revalidateTag()` drops it by. With `prerender` too, the build renders the first copy. See [Cached and refreshed](/docs/rendering#cached-and-refreshed-revalidate).

Behind a `guard`, a `before` hook or a credential, only the server keeps the copy: the answer says `private, no-cache` ([Behind a guard or a hook](/docs/rendering#behind-a-guard-or-a-hook)). Each build has its own copies, and a store that fails never stops a page ([Where the cache lives](/docs/rendering#where-the-cache-lives)). A CDN keeps its copies when you deploy, so purge it then: a page of the last build names files the new one may not have.

`revalidate` is a [route rule](/docs/routing#route-rules): a layout or the config's `rules` can set it for many
routes at once.

### Purging the CDN by tag

`revalidateTag('news')` drops the server's copies. It purges a CDN only when the app asks: nothing is purged, logged
or added to the answers until you set it up, whatever the adapter.

`cache({ cdn: { host: 'cloudflare' | 'vercel' | 'netlify' } })` (the [`cache()` plugin](/docs/plugins#built-in-plugins), `app.cdn` before) turns on a built-in host: `revalidateTag()` drops that CDN's
copies too, through its purge API, on both runtimes. The answers of routes with `revalidate.tags` then carry the
host's tag header (`Cache-Tag`, `Vercel-Cache-Tag`, `Netlify-Cache-Tag`; `cdn.tagHeader` names another), so the
CDN knows what to drop.

```ts
// fyrqo.config.ts
import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare'
import { defineConfig } from 'fyrqo/config'
import { cache } from 'fyrqo/plugins'

export default defineConfig({
  adapter: cloudflareAdapter(),
  plugins: [cache({ cdn: { host: 'cloudflare' } })],
})
```

| Host | Credentials (environment variables) |
| --- | --- |
| Cloudflare | `CLOUDFLARE_API_TOKEN` (a token with the Cache Purge permission), `CLOUDFLARE_ZONE_ID` |
| Vercel | `VERCEL_TOKEN`, `VERCEL_PROJECT_ID`, `VERCEL_TEAM_ID` (none for a personal account) |
| Netlify | `NETLIFY_PURGE_API_TOKEN`, `NETLIFY_SITE_ID` |

`cdn.env` names other variables (`env: { token: 'CF_PURGE_TOKEN' }`). The call goes through the app's
[`fetch`](/docs/rust-backend#outbound-http), so `server.fetch.allow` must let the host's API through when it is set. A
purge that fails (a missing variable, an error from the API) is logged and never fails the request that asked.

For any other CDN (Fastly, Akamai, your own), export `cdn` from `src/hooks.ts` with your own purge. It takes the place
of `cache({ cdn })`, gets the tags, and is logged the same way when it fails. Its `tagHeader` is the header the tagged answers
carry; without one they carry none. It runs on the TypeScript runtime only: a Rust build warns that it is left out.

```ts
// src/hooks.ts
import type { CdnPurge } from 'fyrqo/server'

export const cdn = {
  tagHeader: 'Surrogate-Key',
  purge: async (tags) => {
    const answer = await fetch('https://cdn.example/purge', {
      method: 'POST',
      headers: { authorization: `Bearer ${process.env.CDN_TOKEN}` },
      body: JSON.stringify({ tags }),
    })
    if (!answer.ok) throw new Error(`the CDN answered ${answer.status}`) // so that the log says it
  },
} satisfies CdnPurge
```

It lives in the hooks and not in the config because the config reaches the built server as JSON, where a function
would be lost.

The copy is shared, so it is rendered without the visitor: the stored render sees the URL (host, path, query string), the route's params, the typed query and the locale, and neither cookies, other request headers nor the `ctx.locals` the hooks filled. A response that is not `200`, sets a cookie or is `private` or `no-store` is never stored. Hooks take a single request out of the cache by calling `ctx.setHeader('cache-control', 'private')` (or `no-store`), or by setting a cookie, before `resolve(ctx)`: the decision is made before the cache is read. See [what a cached copy is made from](/docs/rendering#what-a-cached-copy-is-made-from).
