---
title: Rendering modes
description: SSR, streaming, hybrid prerender, incremental regeneration (ISR), client-only pages and static sites. One app can mix them per page; here's when to use each.
section: Data & server
order: 6
---

# Rendering modes

Every page is HTML from the server. What changes is **when** that HTML is made. You pick per page with one export, and one app can mix all of them.

| Mode | Set with | HTML is made | Best for |
| --- | --- | --- | --- |
| **SSR** *(default)* | nothing | on every request | personal or always-fresh pages: dashboards, carts, search results |
| **Streaming SSR** | `defer`, `<Suspense>`, async components, `+loading` | on every request, slow parts sent later | pages with one slow piece of data |
| **Prerender** (hybrid) | `export const prerender = true` | once, at build time | pages that only change on deploy: landing, about, docs |
| **ISR** | `export const revalidate = 60` | on the first request, then again in the background when stale | pages that change, but not per visitor: blog index, product pages, news |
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

`fyrqo build` writes `about.html` next to your static files. Bun, Node and Deno serve it before the app runs; Cloudflare, Vercel and Netlify serve it from their CDN, so the function is never called. For a dynamic route, list the params to build:

```tsx title="src/routes/blog/[slug]/+page.tsx"
export const prerender = true
export const entries = () => posts.map((p) => ({ slug: p.slug }))
```

Paths not in `entries()` still work: the server renders them on request. Two pages that would write the same file (`/` and `/index` both write `index.html`, or a page and a file in `public/`) stop the build with both names. Pages with an `action` aren't prerendered (a form post needs the server).

> [!WARNING]
> A prerendered page is a public file: hosts serve it without running your app, so [middleware](/docs/middleware) and loaders don't run for it. Don't prerender pages that need a login.

## ISR (incremental regeneration)

Like prerender, but the copy refreshes itself while the site runs:

```tsx title="src/routes/news/+page.tsx"
export const revalidate = 60 // seconds

export async function loader() {
  return { stories: await db.stories.latest() }
}
```

1. The first visitor renders the page; it's cached (`x-fyrqo-cache: MISS`).
2. For the next 60 seconds every visitor gets the cached copy instantly (`HIT`).
3. After that, a visitor still gets the cached copy right away (`STALE`), and **one** fresh render starts in the background. On Cloudflare, Vercel and Netlify it runs under `waitUntil`, so it finishes after the response. AWS Lambda has no `waitUntil`: there the fresh render pauses with the function and completes on its next request.
4. A copy older than `revalidate` + `isr.staleWhileRevalidate` (default a day) is never served: the next visitor waits for a fresh render (`MISS`).

The response also carries `Cache-Control: s-maxage=60, stale-while-revalidate`, so CDNs in front of your app cache it with the same rules. Set your own with `export const cache`.

**Fresh, or fast?** Serving the stale copy (step 3) keeps every response instant, at the price of one visitor seeing the old page after it expired. If a page past `revalidate` must never be shown, turn it off:

```ts title="fyrqo.config.ts"
export default defineConfig({
  app: { isr: { serveStale: false } },
})
```

Then the first visitor after the 60 seconds waits for the fresh render (`MISS`), and visitors arriving during that render share it: the page still renders once. `Cache-Control` drops `stale-while-revalidate`, so CDNs don't serve an old copy either.

| `isr` option | Default | What it does |
| --- | --- | --- |
| `serveStale` | `true` | Past `revalidate`: `true` serves the cached copy and refreshes it behind; `false` renders fresh for the request. |
| `staleWhileRevalidate` | `86400` | Seconds after `revalidate` a copy may still be served stale. Older copies render fresh. |
| `maxEntries` | `500` | Pages kept by the in-memory cache. |

**Refresh on demand** after you change data, from an action or an endpoint:

```ts title="src/routes/admin/publish/+server.ts"
import { json, revalidatePath } from 'fyrqo/server'

export async function POST() {
  await db.stories.publish()
  await revalidatePath('/news') // also drops /news?page=2, other query strings and /es/news
  return json({ ok: true })
}
```

Change the data first, then call `revalidatePath`. A render of the page that was already on its way read the data as it was: the visitor it was for gets that page, but it is not put in the cache, and the next request renders the page again. The server that runs `revalidatePath` knows its own renders only: with a store shared between instances (Workers KV), a render that another instance began before the call can still store its copy, which then lives until `revalidate`.

**What a cached page is made from.** The copy is for everyone, so it is rendered for no one in particular. Its loaders (the page's and the layouts' around it) get:

| | In the render that is stored |
| --- | --- |
| `ctx.url`, `ctx.params`, `ctx.search`, `ctx.locale` | The request's: they are what names the copy (host, path, query string, locale) |
| `ctx.request` | A `GET` for the same URL with no cookie, no `Authorization` and no other header of the visitor's |
| `ctx.locals` | Empty. What the hooks put there was for the visitor who happened to miss the cache |
| `ctx.kv`, `ctx.db`, `ctx.files`, `ctx.platform` | As in any request |

So a page under `revalidate` can depend on its URL and on data everyone may see, and on nothing else. A loader that needs `ctx.locals` (a database client the hooks open, say) fails in that render: the page is then not cached, and every request renders it again. Create such things where the loader can reach them without the hooks.

What's never cached, so ISR can't leak one visitor's page to another:

- responses that aren't `200` (errors, redirects, not found)
- responses that set a cookie
- responses marked `private` or `no-store`: a page's `export const cache`, or a loader's `ctx.setHeader('cache-control', 'private')`. That visitor gets their own render, with the directive kept
- `POST` and other non-`GET` requests
- anything in `fyrqo dev`

**Taking one request out.** Whether a request is answered from the shared copy is decided before the cache is read, from what the hooks have set by then. A request whose hooks called `ctx.setHeader('cache-control', 'private')` (or `no-store`) or set a cookie before `resolve(ctx)` is rendered for that visitor alone, with their `ctx.locals`: it is not answered from the cache and its page is not stored. Everyone else keeps getting the shared copy:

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

**Where pages are cached.** In memory by default, per server instance (`isr.maxEntries` pages). On Cloudflare Workers every isolate would have its own copy, so keep them in Workers KV instead, shared by all of them:

```ts title="fyrqo.config.ts"
export default defineConfig({
  app: { isr: { store: { driver: 'cloudflare-kv', binding: 'ISR_CACHE' } } },
})
```

Entries live under `isr:` (`isr.store.prefix`: two apps that share one namespace need a prefix each) and expire once they are too old to serve even stale. KV is eventually consistent: after a `revalidatePath`, another location may serve the old page for up to a minute. For anything else, pass your own `CacheStore` as `app.cache`.

> [!WARNING]
> Everyone gets the same cached copy. A page under `revalidate` whose loader, or the loader of a layout around it, reads cookies, an `Authorization` header or `locals.user` finds none of them in the render that is stored, so it shows the signed-out page to everybody, signed in or not. Keep personal pages on plain SSR, take signed-in requests out in the hooks (above), or move what is personal into an island that fetches it.

### Where the cache lives

In memory by default: up to 500 pages per server instance, least recently used dropped first. With several instances, or on serverless platforms where instances come and go, plug in a shared store:

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { redisCache } from './src/lib/cache.ts'

export default defineConfig({ app: { cache: redisCache } })
```

A store is four methods:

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

Use `memoryCache(max)` for an in-memory store with a different size.

A store may answer late: a write can show before its promise resolves, or after. When `revalidatePath` comes while a render's write is on its way, the server deletes that copy once the write is answered, and the next render of the page writes only after that delete, so the late answer can't remove the newer copy or replace it. Both runtimes do this, per server instance.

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
- The same for every visitor, but changes on its own (new posts, prices)? **ISR**, with `revalidatePath` when you know it changed.
- Different per visitor, or must be exact (stock, account)? **SSR**, plus **streaming** for the slow part.
- Can only run in a browser? An **island** for that part, or **`ssr = false`** for the whole page.
- No server at all? **Static site.**
