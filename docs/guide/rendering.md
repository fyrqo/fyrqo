---
title: Rendering modes
description: SSR, streaming, prerender, cached and refreshed routes (revalidate), the Cache-Control you send, client-only pages and static sites. One app can mix them per route.
section: Data & server
order: 6
---

# Rendering modes

Every page is HTML from the server. What changes is **when** that HTML is made. You pick per route with three exports, `prerender`, `revalidate` and `cache`, the same on pages and on `GET` endpoints, and one app can mix all of them.

| Mode | Set with | HTML is made | Best for |
| --- | --- | --- | --- |
| **SSR** *(default)* | nothing | on every request | personal or always-fresh pages: dashboards, carts, search results |
| **Streaming SSR** | `defer`, `<Suspense>`, async components, `+loading` | on every request, slow parts sent later | pages with one slow piece of data |
| **Prerender** (hybrid) | `export const prerender = true` | once, at build time | pages that only change on deploy: landing, about, docs |
| **Cached** | `export const revalidate = 60` | on the first request (or at build), then again when stale or on a timer | pages and APIs that change, but not per visitor: blog index, product pages, news, feeds |
| **Client-only** (SPA) | `export const ssr = false` | in the browser | pages built on browser-only code: canvas, maps, editors |
| **Static site** | `staticAdapter()` | every page at build time | sites with no server at all (this website) |

## SSR

The default. The loader runs, the page renders, the visitor gets fresh HTML. Nothing to configure.

## Prerender

Render a page once when you build, and serve the file:

```tsx title="src/routes/about/+page.tsx"
export const prerender = true

export default function About() {
  return <h1>About us</h1>
}
```

`fyrqo build` writes `about.html` next to your static files. Bun, Node and Deno serve it before the app runs; Cloudflare, Vercel and Netlify serve it from their CDN, so the function is never called. For a dynamic route, name the params to build:

```tsx title="src/routes/blog/[slug]/+page.tsx"
export const prerender = { entries: () => posts.map((p) => ({ slug: p.slug })) }
```

Paths not in `entries` still work: the server renders them on request, and a dynamic route without `entries` is rendered on its first request. Two pages that would write the same file (`/` and `/index` both write `index.html`, or a page and a file in `public/`) stop the build with both names. Pages with an `action` aren't prerendered (a form post needs the server).

A `GET` endpoint prerenders the same way: `export const prerender = true` in `src/routes/feed.json/+server.ts` writes `feed.json` with what `GET` returns.

> [!WARNING]
> A prerendered page is a public file: hosts serve it without running your app, so [middleware](/docs/middleware) and loaders don't run for it. Don't prerender pages that need a login.

## Cached and refreshed: `revalidate`

A route with `revalidate` keeps one rendered copy on the server and refreshes it while the site runs (often called incremental regeneration, or ISR):

```tsx title="src/routes/news/+page.tsx"
export const revalidate = 60 // seconds: the same as { after: 60 }

export async function loader() {
  return { stories: await db.stories.latest() }
}
```

1. The first visitor renders the page; it's cached (`x-fyrqo-cache: MISS`).
2. For the next 60 seconds every visitor gets the cached copy instantly (`HIT`).
3. After that, a visitor still gets the cached copy right away (`STALE`), and **one** fresh render starts in the background. On Cloudflare, Vercel and Netlify it runs under `waitUntil`, so it finishes after the response. AWS Lambda has no `waitUntil`: there the fresh render pauses with the function and completes on its next request.
4. A copy older than `after` + `stale` (default a day) is never served: the next visitor waits for a fresh render (`MISS`).

The response also carries `Cache-Control: public, max-age=0, s-maxage=60, stale-while-revalidate=86400`, so CDNs in front of your app cache it with the same rules. [`cache`](#the-header-cache) replaces it.

The object form says more:

```ts
export const revalidate = { after: 60, stale: 600 }    // stale after 60 s; a stale copy may be served up to 600 s while it refreshes

// To use an alternative, replace the export above.
// export const revalidate = { every: 60 }                 // refreshed on a timer every 60 s, requests or not
// export const revalidate = { after: 60, stale: false }   // never serve stale: the visitor waits for the fresh copy
// export const revalidate = { after: 3600, tags: ['news'] } // revalidateTag('news') refreshes it
```

| Key | What it does |
| --- | --- |
| `after` | Seconds a copy is fresh. The first request after that refreshes it. |
| `every` | Seconds between refreshes on a timer, whether requests come or not. A copy is fresh for that long, as with `after`. |
| `stale` | Seconds past `after` a stale copy may still be served while the fresh one renders, or `false`: the request waits for the fresh one (requests arriving during that render share it, so it still renders once, and `Cache-Control` drops `stale-while-revalidate`). Default `app.revalidate.stale`, a day. |
| `tags` | Names [`revalidateTag()`](#refresh-on-demand) refreshes this route's copies by. |

With neither `after` nor `every` (`{ tags: ['news'] }`), a copy stays until `revalidatePath` or `revalidateTag` drops it.

**`every` needs something that keeps time.** On `fyrqo/serve` (the `bun`, `node` and `deno` adapters) and on `fyrqo-server` (Rust), each cached path gets a timer that refreshes it in the background. Serverless hosts (Cloudflare, Vercel, Netlify, AWS Lambda) start the app per request and keep no timers: the build warns, naming the route, and there a copy is refreshed by the first request after `every` seconds, like `after`.

**The app's default `stale`** is `app.revalidate.stale`:

```ts title="fyrqo.config.ts"
export default defineConfig({
  app: { revalidate: { stale: false } }, // no route serves a stale copy unless it says so
})
```

**`GET` endpoints** take the same `revalidate`: the answer is kept (text and JSON; a binary body is not stored) and served as a page's would be, apart from a page at the same URL. Only `GET` and `HEAD` requests are answered from the cache.

**With `prerender`.** `prerender` and `revalidate` together: the build renders the copy (once per `entries` item) and the server's cache starts with it, then refreshes it on its schedule. The copy is not a static file, so hosts never serve it past its schedule. A copy older than `after` + `stale` when the server starts is rendered anew on its first request.

### Refresh on demand

After you change data, from an action or an endpoint:

```ts title="src/routes/admin/publish/+server.ts"
import { json, revalidatePath, revalidateTag } from 'fyrqo/server'

// The guard in src/routes/admin/+layout.tsx decides who may call it.
export async function POST() {
  await db.stories.publish()
  await revalidatePath('/news') // also drops /news?page=2, other query strings and /es/news
  await revalidateTag('news')   // every route with `tags: ['news']`
  return json({ ok: true })
}
```

Change the data first, then call `revalidatePath` or `revalidateTag`. A render that was already on its way read the data as it was: the visitor it was for gets that copy, but it is not put in the cache, and the next request renders anew. The server that runs them knows its own renders and tags only: with a store shared between instances (Workers KV), call `revalidateTag` where the copies were made, and a render that another instance began before the call can still store its copy, which then lives until it is stale.

### What a cached copy is made from

The copy is for everyone, so it is rendered for no one in particular. Its loaders (the page's and the layouts' around it), or the endpoint's `GET`, get:

| What a loader reads | In the render that is stored |
| --- | --- |
| `ctx.url`, `ctx.params`, `ctx.search`, `ctx.locale` | The request's: they are what names the copy (host, path, query string, locale) |
| `ctx.request` | A `GET` for the same URL with no cookie, no `Authorization` and no other header of the visitor's |
| `ctx.locals` | Empty. What the hooks put there was for the visitor who happened to miss the cache |
| `ctx.kv`, `ctx.db`, `ctx.files` | As in any request |
| `ctx.platform`, `ctx.tls` | The host's bindings (`env`), and nothing about the visitor: no address, country or client certificate |

So a route under `revalidate` can depend on its URL and on data everyone may see, and on nothing else. A loader that needs `ctx.locals` (a database client the hooks open, say) fails in that render: the page is then not cached, and every request renders it again. Create such things where the loader can reach them without the hooks.

What's never stored in the shared cache, so it can't leak one visitor's page to another:

- responses that aren't `200` (errors, redirects, not found)
- responses that set a cookie
- responses marked `private` or `no-store`: a route's `cache`, or a loader's `ctx.setHeader('cache-control', 'private')`. That visitor gets their own render, with the directive kept
- `POST` and other non-`GET` requests
- anything in `fyrqo dev`

**Taking one request out.** Whether a request is answered from the shared copy is decided before the cache is read, from what the hooks have set by then. A request whose hooks called `ctx.setHeader('cache-control', 'private')` (or `no-store`) or set a cookie before `resolve(ctx)` is rendered for that visitor alone, with their `ctx.locals`: it is not answered from the cache and its copy is not stored. Everyone else keeps getting the shared copy:

```ts title="src/hooks.ts"
import type { Handle } from 'fyrqo/server'
import { userFromSession } from './lib/auth.ts'

export const handle: Handle = async ({ ctx, resolve }) => {
  ctx.locals.user = await userFromSession(ctx.request)
  // Signed in: this visitor's pages are their own, also where a page has `revalidate`.
  if (ctx.locals.user) ctx.setHeader('cache-control', 'private, no-store')
  return resolve(ctx)
}
```

A header changed on the response after `resolve(ctx)` comes too late for that choice: the body is already the shared copy, and only what caches in front of the app do with the answer changes. Other headers the hooks set with `ctx.setHeader` are not added to a cached copy.

Each query string is its own cache entry (`/news?page=2`).

> [!WARNING]
> Everyone gets the same cached copy. A page under `revalidate` whose loader, or the loader of a layout around it, reads cookies, an `Authorization` header or `locals.user` finds none of them in the render that is stored, so it shows the signed-out page to everybody, signed in or not. Keep personal pages on plain SSR, take signed-in requests out in the hooks (above), or move what is personal into an island that fetches it.

### Where the cache lives

In memory by default: up to `cache({ maxEntries })` (500) copies per server instance, least recently used dropped first. On Cloudflare Workers every isolate would have its own copy, so keep them in Workers KV instead, shared by all of them:

```ts title="fyrqo.config.ts"
export default defineConfig({
  plugins: [cache({ store: { driver: 'cloudflare-kv', binding: 'PAGE_CACHE' } })], // from 'fyrqo/plugins'
})
```

Entries live under `cache:` (`cache.store.prefix`: two apps that share one namespace need a prefix each) and expire once they are too old to serve even stale. KV is eventually consistent: after a `revalidatePath`, another location may serve the old copy for up to a minute.

For anything else, give the handler a `CacheStore` of your own as `cache.store` (TS runtime). A store is four methods:

```ts title="src/lib/cache.ts"
import type { CacheStore } from 'fyrqo/server'

export const redisCache: CacheStore = {
  get: async (key) => JSON.parse((await redis.get(`page:${key}`)) ?? 'null') ?? undefined,
  set: (key, entry) => redis.set(`page:${key}`, JSON.stringify(entry)),
  delete: (key) => redis.del(`page:${key}`),
  // Optional: lets revalidatePath('/news') drop /news?page=2 as well.
  keys: () => redis.keys('page:*').then((k) => k.map((x) => x.slice(5))),
}
```

```ts title="server.ts"
import { createApp } from './dist/server/app.js'
import { manifest, options } from './dist/server/entry.js'
import { seed } from './dist/server/seed.js'
import { redisCache } from './src/lib/cache.ts'

export const handler = createApp(manifest, { ...options, cache: { store: redisCache } }, seed)
```

The options of `fyrqo.config.ts` reach the built server as JSON, so a store object written there can't: the build says so. Use `memoryCache(max)` for an in-memory store with a different size.

A store may answer late: a write can show before its promise resolves, or after. When `revalidatePath` comes while a render's write is on its way, the server deletes that copy once the write is answered, and the next render writes only after that delete, so the late answer can't remove the newer copy or replace it. Both runtimes do this, per server instance.

## The header: `cache`

`export const cache` sets the `Cache-Control` a page or `GET` endpoint sends: a string, the directives as an object, or `false` for `no-store`:

```ts
export const cache = 'public, max-age=300'

// To use an alternative, replace the export above.
// export const cache = { public: true, maxAge: 300, sMaxAge: 600, staleWhileRevalidate: 60 }
// export const cache = false // no-store
```

The object takes `public`, `private`, `noStore`, `noCache`, `mustRevalidate`, `immutable` (flags) and `maxAge`, `sMaxAge`, `staleWhileRevalidate` (seconds). When set, it wins over the header `revalidate` derives. A route whose `cache` says `private` or `no-store` is never stored in the shared cache, whatever its `revalidate`. A loader's or handler's own `Cache-Control` still wins over both.

## Streaming

Send everything that's ready at once, and stream slow parts in when their data arrives. See [Streaming & Suspense](/docs/streaming).

## Client-only pages

Some code can't run on a server: it reads `window`, draws on a canvas, or uses a library that touches the DOM when imported. Render that page in the browser only:

```tsx title="src/routes/chart/+page.tsx"
import { onMount, type PageProps } from 'fyrqo'

export const ssr = false

export async function loader() {
  return { points: await db.metrics.week() }
}

export default function Chart(props: PageProps<{ points: number[] }>) {
  let canvas: HTMLCanvasElement | undefined
  onMount(() => draw(canvas, props.data.points, window.devicePixelRatio))
  return <canvas ref={(el) => (canvas = el as HTMLCanvasElement)} />
}
```

- The **server** still runs the loader and the layouts, and sends the page's `+loading` (if there is one) where the page will go. The header, navigation and footer arrive as normal HTML.
- The **browser** renders the page as soon as its JavaScript loads, with the same props: `data`, `params`, `form` and `url`.
- The default export must be a named function: `export default function Chart()`.

Everything the loader returns is sent to the browser (it's in the page as the page's props), so return only what the page needs.

Prefer an [island](/docs/islands) when only part of a page needs the browser: the rest stays fast, indexable HTML. Client-only pages are invisible to search engines that don't run JavaScript.

## Static site

`staticAdapter()` prerenders **every** page and GET endpoint to files, for hosts with no server: GitHub Pages, S3, any CDN. Streamed content is waited for, so files are complete. See [Deployment](/docs/deployment#static).

## Choosing

- Is it the same for every visitor until you deploy? **Prerender.**
- The same for every visitor, but changes on its own (new posts, prices)? **`revalidate`**, with `revalidatePath` or `revalidateTag` when you know it changed, and `prerender` as well to have it ready from the first request.
- Different per visitor, or must be exact (stock, account)? **SSR**, plus **streaming** for the slow part.
- Can only run in a browser? An **island** for that part, or **`ssr = false`** for the whole page.
- No server at all? **Static site.**
