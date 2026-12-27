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
import type { PageProps } from 'fyrqo'
import { posts } from '../../../lib/posts.ts'

export const prerender = { entries: () => posts.map((p) => ({ slug: p.slug })) }

export default function Post({ params }: PageProps<'/blog/[slug]'>) {
  return <h1>{posts.find((p) => p.slug === params.slug)?.title}</h1>
}
```

Paths not in `entries` still work: the server renders them on request, and a dynamic route without `entries` is rendered on its first request. A file has the decoded name of its address: `/%C3%BCber-uns` is `über-uns.html` ([what stays escaped](/docs/deployment#static)). Two pages that would write the same file (`/` and `/index` both write `index.html`, or a page and a file in `public/`) stop the build with both names. Pages with an `action` aren't prerendered (a form post needs the server).

Fyrqo's servers read the names in that folder once, when they start, so a request for any other page or endpoint asks nothing of the disk. A page that you put there later is served after a restart. A file that is asked for with its ending (`/app.css`, `/news.html`) and everything under `/.well-known/` is found at once.

A `GET` endpoint prerenders the same way: `export const prerender = true` in `src/routes/feed.json/+server.ts` writes `feed.json` with what `GET` returns. The build also keeps the headers of the answer, such as its type and its `Cache-Control`: Fyrqo's servers send the file with them, and hosts get them as header rules. A cookie, an `ETag` and `Vary` are left out, because one file answers everybody.

> [!WARNING]
> A prerendered page is a public file: hosts serve it without running your app, so [middleware](/docs/middleware) and loaders don't run for it. Don't prerender pages that need a login.

## Cached and refreshed: `revalidate`

A route with `revalidate` keeps one rendered copy on the server and refreshes it while the site runs (often called incremental regeneration, or ISR):

```tsx title="src/routes/news/+page.tsx"
import type { PageProps, RequestContext } from 'fyrqo'

export const revalidate = 60 // seconds: the same as { after: 60 }

export async function loader(ctx: RequestContext<'/news'>) {
  return ctx.db.query<{ title: string }>('SELECT title FROM stories ORDER BY id DESC LIMIT 20')
}

export default function News({ data }: PageProps<'/news'>) {
  return <ul>{data.map((story) => <li>{story.title}</li>)}</ul>
}
```

1. The first visitor renders the page; it's cached (`x-fyrqo-cache: MISS`).
2. For the next 60 seconds every visitor gets the cached copy instantly (`HIT`).
3. After that, a visitor still gets the cached copy right away (`STALE`), and **one** fresh render starts in the background. On Cloudflare, Vercel and Netlify it runs under `waitUntil`, so it finishes after the response. On AWS Lambda the function ends when the fresh render is done, so the visitor who starts it waits for it, unless the function [streams](/docs/deployment#aws-lambda).
   - When that render fails (a database that is down, an `error(503)`), the copy stays, the error is logged, and the next visitor's request tries again.
   - When it finds that the page is gone or has moved (a 404, a 410 or a redirect), the copy ends: the next visitor gets that answer.
4. A copy older than `after` + `stale` (default a day) is never served: the next visitor waits for a fresh render (`MISS`).

The response also carries `Cache-Control: public, max-age=0, s-maxage=60, stale-while-revalidate=86400`, so CDNs in front of your app cache it with the same rules. [`cache`](#the-header-cache) replaces it. A route [behind a guard or a hook](#behind-a-guard-or-a-hook) is kept by your server alone.

The object form says more:

```ts
export const revalidate = { after: 60, stale: 600 }    // stale after 60 s; a stale copy may be served up to 600 s while it refreshes

// To use an alternative, replace the export above.
// export const revalidate = { every: 60 }                 // refreshed on a timer every 60 s, as long as it is asked for
// export const revalidate = { after: 60, stale: false }   // never serve stale: the visitor waits for the fresh copy
// export const revalidate = { after: 3600, tags: ['news'] } // revalidateTag('news') refreshes it
```

| Key | What it does |
| --- | --- |
| `after` | Seconds a copy is fresh. The first request after that refreshes it. |
| `every` | Seconds between refreshes on a timer, so visitors find a fresh copy. A copy that nobody asked for since its last refresh is not refreshed again until its next request, which gets the old copy when that is no older than `every` + `stale`: with `stale: 300` nobody sees one that is more than five minutes late. A copy is fresh for that long, as with `after`. |
| `stale` | Seconds past `after` a stale copy may still be served while the fresh one renders, or `false`: the request waits for the fresh one (requests arriving during that render share it, so it still renders once, and `Cache-Control` drops `stale-while-revalidate`). Default `app.revalidate.stale`, a day. |
| `tags` | Names [`revalidateTag()`](#refresh-on-demand) refreshes this route's copies by. |
| `query` | The query parameters that [make a copy of their own](#which-parameters-count-query). Default: the whole query string does. |

With neither `after` nor `every` (`{ tags: ['news'] }`), a copy stays until `revalidatePath` or `revalidateTag` drops it.

**`every` needs something that keeps time.** On `fyrqo/serve` (the `bun`, `node` and `deno` adapters) and on `fyrqo-server` (Rust), each cached path that is asked for gets a timer that refreshes it in the background. Serverless hosts (Cloudflare, Vercel, Netlify, AWS Lambda) start the app per request and keep no timers: the build warns, naming the route, and there a copy is refreshed by the first request after `every` seconds, like `after`.

**The app's default `stale`** is `app.revalidate.stale`:

```ts title="fyrqo.config.ts"
export default defineConfig({
  app: { revalidate: { stale: false } }, // no route serves a stale copy unless it says so
})
```

**`GET` endpoints** take the same `revalidate`: the answer is kept (text and JSON in UTF-8; any other body, with or without a type, is made anew for each request) and served as a page's would be, apart from a page at the same URL. Only `GET` and `HEAD` requests are answered from the cache.

**With `prerender`.** `prerender` and `revalidate` together: the build renders the copy (once per `entries` item) and the server's cache starts with it, then refreshes it on its schedule. The copy is not a static file, so hosts never serve it past its schedule. A copy older than `after` + `stale` when the server starts is rendered anew on its first request.

### Which parameters count: `query`

Each query string has a copy of its own: `/news?page=2` and `/news?page=2&utm_source=mail` are rendered twice. Name the
parameters that change the page, and the others make no copy:

```ts
export const revalidate = { after: 300, query: ['page', 'sort'] }
```

| Address | Its copy |
| --- | --- |
| `/news?sort=new&utm_source=mail&page=2` | `/news?page=2&sort=new`: in the order of the list, whatever the visitor sent |
| `/news?page=2&page=3` | `/news?page=2&page=3`: the values of a repeated one stay in their order |
| `/news?Page=2` | `/news`: names are compared letter by letter |

With `query: []` the page has one copy, whatever the query.

The render for the cache sees the named parameters only, in `ctx.url` and in `ctx.search`. A parameter that you did not
name gets its default from the [`search` schema](/docs/routing#search-params). So nothing else that a visitor
wrote into the address ends up in a page for everybody. Where the schema needs a parameter that isn't named, no copy
can be made, and each visitor gets a render of their own: name it. An island reads the whole address in the browser.

`revalidatePath('/news?sort=new&page=2&x=1')` drops the copy that this address gets, and `revalidatePath('/news')` all
of them.

**In front of the app.** On Netlify the answers carry the list (`Netlify-Vary`), so its CDN keeps as few copies as the
app. An address that repeats a counted parameter, or writes its name with escapes, is not kept there. On Vercel the pages of
[`isr.pages`](/docs/deployment#vercel-incremental-static-regeneration) take the list from `revalidate`. Every other CDN
still keeps a copy for each query string: the page is right there, and your server renders it once.

### Refresh on demand

After you change data, from an action or an endpoint:

```ts title="src/routes/admin/publish/+server.ts"
import { json, type RequestContext, revalidatePath, revalidateTag } from 'fyrqo/server'

// The guard in src/routes/admin/+layout.tsx decides who may call it.
export async function POST(ctx: RequestContext<'/admin/publish'>) {
  await ctx.db.run('UPDATE stories SET public = 1')
  await revalidatePath('/news') // also drops /news?page=2, other query strings, /es/news and /es/noticias
  await revalidateTag('news')   // every route with `tags: ['news']`
  return json({ ok: true })
}
```

Change the data first, then call `revalidatePath` or `revalidateTag`. A render that was already on its way read the data as it was: the visitor it was for gets that copy, but it is not put in the cache, and the next request renders anew.

**Several servers.** All workers of one machine (`server.workers`) have dropped their copies when the call returns, on either runtime. Another machine or container isn't told: publish the path through your own broker (the one of [`drivers.pubsub`](/docs/state-management#across-server-instances)) and call `revalidatePath` in its subscriber on each server, or wait until `after` is over there. A server knows its own renders and tags only: with a store shared between instances (Workers KV), call `revalidateTag` where the copies were made, and a render that another instance began before the call can still store its copy, which then lives until it is stale.

### Behind a guard or a hook

A route with a `guard` or a `before` hook can have `revalidate` too. The guard runs for every request, before the cache is read: a visitor it lets in gets the copy, the others get the guard's answer.

A CDN in front of the app would give its copy away without asking the guard. So the answers of such a route say `Cache-Control: private, no-cache`: only your server keeps a copy for others, and a browser asks again each time. This holds for

- a `guard` or a `before` hook of the page or endpoint, of a layout around it, or of the app (`before` in `src/hooks.ts`)
- a [plugin](/docs/plugins) with a `before` hook, unless the route sets that plugin's rule to `null`
- an endpoint whose `security`, or `api.defaultSecurity`, names a credential.

When the answer is for everybody all the same (the hook only counts visits, say), write the header yourself:

```ts
export const cache = 'public, max-age=0, s-maxage=60, stale-while-revalidate=86400'
```

`fyrqo build` and [`fyrqo routes`](/docs/routing#route-rules) name these routes, what comes before their answer, and the line to write.

A `cache` counts wherever it is written, so `rules: { '/**': { cache: 'public, max-age=60' } }` in the config makes guarded pages public too. The build warns when such a `cache` comes from outside the guard: from the config, or from a layout further out. Write `export const cache = 'private, no-cache'` beside the guard. It warns of a `Cache-Control` in the config's [`headers`](/docs/security#headers) too, which replaces the `cache` of a page: write one for the guarded paths after it.

The `before` of a single method (`route({ before })`) is not counted: it is part of the handler. It runs when the copy is rendered, without the visitor, and not for an answer from the cache. Put a check of the visitor in the endpoint's `guard`.

> [!WARNING]
> [`handle`](/docs/middleware) in `src/hooks.ts` runs for every request and can do anything, so it is not counted here. If yours refuses visitors at a cached route, move that check to a `guard`. A layout's covers every route below it.

### What a cached copy is made from

The copy is for everyone, so it is rendered for no one in particular. Its loaders (the page's and the layouts' around it), or the endpoint's `GET`, get:

| What a loader reads | In the render that is stored |
| --- | --- |
| `ctx.url`, `ctx.path`, `ctx.params`, `ctx.search`, `ctx.locale` | The request's: they are what names the copy (host, path, query string, locale). With [`query`](#which-parameters-count-query), its parameters alone |
| `ctx.request` | A `GET` for the same URL with no cookie, no `Authorization` and no other header of the visitor's |
| `ctx.cookies`, `ctx.tls` | No cookie, no client certificate |
| `ctx.session` | An error that says why: the render has no session |
| `ctx.locals` | Empty. What the hooks put there was for the visitor who happened to miss the cache |
| What plugins add to `ctx` | Made anew: each plugin's [`derive`](/docs/plugins#derive) runs for this render, without the visitor. Its `before` and `after` don't |
| `ctx.platform` | The host's part: `env` with its bindings, `ctx.waitUntil`, timers. No client address, country or `cf`: they are the visitor's |
| `ctx.requestId`, `ctx.audit` | An id of its own, and events without an address or a user |
| `ctx.kv`, `ctx.db`, `ctx.files`, `ctx.jobs`, `ctx.defer` | As in any request |

It is the same in `fyrqo dev`, in production and on both runtimes.

So a route under `revalidate` can depend on its URL and on data everyone may see, and on nothing else. A loader that needs something of the visitor, or what the hooks put in `ctx.locals`, fails in that render: every visitor then gets the error page, which is not stored. You see it in `fyrqo dev` first, where each request gets this render too. What such loaders share (a database client, say) belongs in a plugin's `derive`, or in a module they import. When a plugin's `derive` itself can't do without a visitor, the route is not cached: each visitor gets a render of their own, and the log says why.

What's never stored in the shared cache, so it can't leak one visitor's page to another:

- responses that aren't `200` (errors, redirects, not found)
- responses that set a cookie, on the response or through `ctx`
- responses marked `private` or `no-store`: a route's `cache`, or what a loader or handler sets (`ctx.setHeader('cache-control', 'private')`). That visitor gets their own render, with the directive kept
- `POST` and other non-`GET` requests
- anything in `fyrqo dev`

While a route gives such an answer, each visitor gets a render of their own. The next answer that can be shared goes into the cache.

**Taking one request out.** Whether a request is answered from the shared copy is decided before the cache is read, from what the hooks have set by then. A request whose hooks called `ctx.setHeader('cache-control', 'private')` (or `no-store`) or set a cookie before `resolve(ctx)` is rendered for that visitor alone, with their `ctx.locals`: it is not answered from the cache and its copy is not stored. Everyone else keeps getting the shared copy:

```ts title="src/hooks.ts"
import type { Handle } from 'fyrqo/server'

export const handle: Handle = async ({ ctx, resolve }) => {
  // Signed in: this visitor's pages are their own, also where a page has `revalidate`.
  if (ctx.session.has('userId')) ctx.setHeader('cache-control', 'private, no-store')
  return resolve(ctx)
}
```

A header changed on the response after `resolve(ctx)` comes too late for that choice: the body is already the shared copy, and only what caches in front of the app do with the answer changes. Other headers the hooks set with `ctx.setHeader` are not added to a cached copy, on its first answer either; only `RateLimit` and `RateLimit-Policy` of a [rate limit](/docs/sessions#rate-limits) are.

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

Entries live under `cache:` (`cache.store.prefix`: two apps that share one namespace need a prefix each) and expire once they are too old to serve even stale, or after 30 days when they never are. KV is eventually consistent: after a `revalidatePath`, another location may serve the old copy for up to a minute. [Its limits](/docs/cloudflare#storage-and-the-response-cache) are on the Cloudflare page.

For anything else, give the handler a `CacheStore` of your own as `cache.store`. A store is four methods:

```ts title="src/lib/cache.ts"
import type { CacheStore } from 'fyrqo/server'
import { createClient } from 'redis'

// Without an `error` listener, a lost connection ends the server. With one, the client connects again by itself.
const redis = await createClient({ url: String(process.env.REDIS_URL) })
  .on('error', (e) => console.error('[redis]', e))
  .connect()

export const redisCache: CacheStore = {
  get: async (key) => JSON.parse((await redis.get(`page:${key}`)) ?? 'null') ?? undefined,
  // `ttl`: the seconds the copy can still be served. Let it expire, or the copies of earlier builds stay for good.
  set: async (key, entry, { ttl = 86_400 } = {}) => {
    await redis.set(`page:${key}`, JSON.stringify(entry), { EX: Math.ceil(ttl) })
  },
  delete: async (key) => {
    await redis.del(`page:${key}`)
  },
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

Serve this `handler` as [your own host](/docs/deployment#your-own-host) does.

The options of `fyrqo.config.ts` reach the built server as JSON, so a store object written there can't: the build says so. Use `memoryCache(max)` for an in-memory store with a different size. In Rust, implement `fyrqo::cache::CacheStore` (`set_with_ttl` gets the seconds) and pass it to `App::builder().cache(Arc::new(…))`.

**A store that fails never stops a page.** A cache is a help, not a condition:

- A read that fails, or takes longer than a second, counts as a miss: the page is rendered.
- A copy is written behind the answer (under `waitUntil`, where the host has it), so no visitor waits for a slow store. Meanwhile this server gives out the copy it made.
- One copy is written once a second at most. The newest wins.
- A failure is reported once, to [`handleError`](/docs/error-handling) or the log, and again only after the store has worked.
- Requests that come while a page is rendered for the cache wait for it and share its copy, also when the visitor who began it has left. After 30 seconds, or when the host ends that render, one of them renders the page anew.
- When `revalidatePath` comes while a copy is being written, this server stops giving it out at once, and deletes it when the store is done with it. A late answer can't bring it back.

**A copy belongs to the build that made it.** Its HTML names that build's files, so another build's copy counts as missing: a new build renders its pages anew, also when it shares a store with the servers of the last one, which go on with their own. The same app built twice counts as one build. `revalidatePath` drops the copies of every build, in a store with `keys`.

A CDN in front of the app knows nothing of builds: it may go on with a page that names files the new build no longer has. Purge it when you deploy.

## The header: `cache`

`export const cache` sets the `Cache-Control` a page or `GET` endpoint sends: a string, the directives as an object, or `false` for `no-store`:

```ts
export const cache = 'public, max-age=300'

// To use an alternative, replace the export above.
// export const cache = { public: true, maxAge: 300, sMaxAge: 600, staleWhileRevalidate: 60 }
// export const cache = false // no-store
```

The object takes `public`, `private`, `noStore`, `noCache`, `mustRevalidate`, `immutable` (flags) and `maxAge`, `sMaxAge`, `staleWhileRevalidate` (seconds). When set, it wins over the header `revalidate` derives, also where a [guard](#behind-a-guard-or-a-hook) made that `private`. A route whose `cache` says `private` or `no-store` is never stored in the shared cache, whatever its `revalidate`. A `Cache-Control` that a loader, a handler or a hook sets wins over `cache`. Answers from the shared cache are the exception: they send the route's `cache`, or the header `revalidate` derives.

**An answer that is one visitor's says `private`.** A page goes out with `private, no-cache` instead of `no-cache`, and a `GET` endpoint with `private` instead of nothing, when its answer

- was made from the session the visitor came with (`ctx.session`, a `session` store) or from a cookie they sent (`ctx.cookies.get`), in the route or in a hook before it: a hook that reads the session on every request makes every page of a signed-in visitor private;
- is behind a `guard`, of the route or of a layout around it, and the request came with a cookie or an `Authorization` header: a guard may know the visitor from these without `ctx.session` and `ctx.cookies`, as a library for sign-ins does that reads the headers;
- sets a cookie.

So no CDN, no proxy and no [service worker](/docs/pwa#offline) shows it to the next visitor. Whatever your app says about caches wins: `cache`, `ctx.setHeader('cache-control', …)` or the [`headers`](/docs/security#headers) of the config. `public, no-cache` is how to say that everybody may have a page that looked at the session, or that a guard lets everybody in to. A field that only a CDN reads (`CDN-Cache-Control`, `Surrogate-Control`) wins too: the CDN goes by it and not by `Cache-Control`, so set it only for paths whose pages are the same for everybody. A route without a guard that reads `ctx.request.headers` for the visitor, itself or in a hook, has to say `private` itself.

## Streaming

Send everything that's ready at once, and stream slow parts in when their data arrives. See [Streaming & Suspense](/docs/streaming).

## Client-only pages

Some code can't run on a server: it reads `window`, draws on a canvas, or uses a library that touches the DOM when imported. Render that page in the browser only:

```tsx title="src/routes/chart/+page.tsx"
import { onMount, type PageProps } from 'fyrqo'

export const ssr = false

export const loader = () => ({ points: [3, 5, 4, 8] })

export default function Chart(props: PageProps<'/chart'>) {
  let canvas!: HTMLCanvasElement
  onMount(() => {
    const pen = canvas.getContext('2d')
    for (const [x, y] of props.data.points.entries()) pen?.fillRect(x * 20, 0, 16, y * 10)
  })
  return <canvas ref={(el) => (canvas = el)} />
}
```

- The **server** still runs the loader and the layouts, and sends the page's `+loading` (if there is one) where the page will go. The header, navigation and footer arrive as normal HTML.
- The **browser** renders the page as soon as its JavaScript loads, with the same props: `data`, `params`, `form` and `url`. With [client navigation](/docs/navigation), a link that changes only the query keeps the page and its state when `data`, `params` and `form` are the same as before, and `url` stays the address the page started at. Read the query with [`searchParam()`](/docs/persistence#url-state-searchparam), which follows the link.
- The default export must be a named function: `export default function Chart()`.

Everything the loader returns is sent to the browser (it's in the page as the page's props), so return only what the page needs.

Prefer an [island](/docs/islands) when only part of a page needs the browser: the rest stays fast, indexable HTML. Client-only pages are invisible to search engines that don't run JavaScript.

## Static site

`staticAdapter()` prerenders **every** page and GET endpoint to files, for hosts with no server: GitHub Pages, S3, any CDN ([what each needs](/docs/deployment#what-a-static-host-has-to-do)). Streamed content is waited for, so files are complete. See [Deployment](/docs/deployment#static).

## Choosing

- Is it the same for every visitor until you deploy? **Prerender.**
- The same for every visitor, but changes on its own (new posts, prices)? **`revalidate`**, with `revalidatePath` or `revalidateTag` when you know it changed, and `prerender` as well to have it ready from the first request.
- Different per visitor, or must be exact (stock, account)? **SSR**, plus **streaming** for the slow part.
- Can only run in a browser? An **island** for that part, or **`ssr = false`** for the whole page.
- No server at all? **Static site.**
