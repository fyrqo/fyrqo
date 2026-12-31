---
title: Routing
description: File-based routes with pages, nested layouts, dynamic params, rest params, groups, endpoints, error and 404 pages, typed route ids, href() and search params.
section: Core concepts
order: 1
---

# Routing

Routes are folders under `src/routes`. Files whose names start with `+` define what a folder does. Static folder names can use Unicode. The matcher accepts the encoded URL a browser sends. Use a whole segment for each parameter, with a distinct name made of letters, digits or underscores. A literal like `[name].txt` is a static filename. Route scanning rejects unmatched brackets, repeated names and ambiguous pairs such as `/posts/[id]` and `/posts/[slug]`.

| File | Purpose |
| --- | --- |
| `+page.tsx` | The page at this URL |
| `+layout.tsx` | Wraps this folder's pages and every page below it |
| `+server.ts` | An endpoint: `GET`, `POST`, … functions that return a `Response` |
| `+error.tsx` | Error page for this folder and below. See [Error handling](/docs/error-handling) |
| `+404.tsx` | Not-found page for this folder and below |
| `+loading.tsx` | Placeholder while a page in this folder loads. See [Loading states](/docs/loading-states) |

```text
src/routes/
├─ +page.tsx                    →  /
├─ about/+page.tsx              →  /about
├─ blog/[slug]/+page.tsx        →  /blog/:slug
├─ docs/[...path]/+page.tsx     →  /docs, /docs/a/b/c
├─ [[lang]]/about/+page.tsx     →  /about, /fr/about   (optional segment)
├─ (marketing)/pricing/+page.tsx →  /pricing   (groups don't change the URL)
├─ api/users/+server.ts         →  /api/users
└─ feed.xml/+server.ts          →  /feed.xml
```

When several routes match, static segments win over `[params]`, params over `[[optional]]` ones, and those over `[...rest]`. An optional or rest segment that matches nothing loses to the route without it: with both `catalog/+page.tsx` and `catalog/[...path]/+page.tsx`, `/catalog` is the index page and `/catalog/a/b` the catch-all. A missing optional segment is left out of `params` (`params.lang` is `undefined` at `/about`).

Nothing assumes an API lives under `/api`: endpoints answer wherever their folders are (`/api`, `/v1`, a route
group). To serve every endpoint under one prefix without moving files, set `api.base`:

```ts
// fyrqo.config.ts: src/routes/users/+server.ts answers /v1/users
export default defineConfig({ api: { base: '/v1' } })
```

A page in the same folder as an endpoint stays at the folder's URL. The OpenAPI document, the typed client and
both runtimes follow the base.

To run code for every request (auth, headers, redirects), see [Middleware](/docs/middleware).

## Pages

```tsx title="src/routes/blog/[slug]/+page.tsx"
import type { PageProps, RequestContext } from 'fyrqo'
import { notFound } from 'fyrqo/server'
import { getPost } from '../../../lib/posts.ts'

export const loader = async ({ params }: RequestContext<'/blog/[slug]'>) => {
  const post = await getPost(params.slug) // params.slug: string
  if (!post) throw notFound('Post not found')
  return post
}

export const head = ({ data }: Pick<PageProps<'/blog/[slug]'>, 'data'>) => ({ title: data.title, description: data.excerpt })

export default function PostPage({ data }: PageProps<'/blog/[slug]'>) {
  return <article innerHTML={data.html} />
}
```

`'/blog/[slug]'` is the page's **route id**: its folder path, without route groups. See [Typed routes](#typed-routes).

A page module can export:

| Export | What it does |
| --- | --- |
| `default` | The page component: receives `{ data, params, url, form }`, and `search` when the page exports one |
| `search` | A schema for the query string: `ctx.search` and `props.search`, parsed and typed ([Search params](#search-params)) |
| `loader` | Loads data on the server; runs in parallel with layout loaders |
| `action` | Handles form `POST`s ([Loaders & actions](/docs/data-loading)) |
| `head` | `{ title, description, meta, links }` or a function of `{ data, params, url }` |
| `cache` | `Cache-Control` for the HTML: a string, `{ public, maxAge, … }` or `false` (default `no-cache`; [The header](/docs/rendering#the-header-cache)) |
| `prerender` | `true`, or `{ entries }` with a dynamic route's params: render once at build time ([Rendering modes](/docs/rendering#prerender)) |
| `revalidate` | Seconds, or `{ after, every, stale, tags, query }`: cache the page and refresh it ([Cached and refreshed](/docs/rendering#cached-and-refreshed-revalidate)) |
| `ssr` | `false`: render the page in the browser only ([Client-only pages](/docs/rendering#client-only-pages)) |

## Layouts

```tsx title="src/routes/+layout.tsx"
import type { LayoutProps } from 'fyrqo'

export default function Layout(props: LayoutProps<'/'>) {
  return (
    <>
      <header>…</header>
      <main>{props.children}</main>
    </>
  )
}
```

Layouts nest from the routes root down. They can also export `loader` and `head`. A page's `head` overrides its layouts' values. A layout's id is its folder, route groups kept: `LayoutProps<'/(app)'>`. A layout that is there for its `rules` or its `guard` alone returns its children: `export default ({ children }: LayoutProps) => children`.

## Names that are a letter off

Fyrqo finds files and exports by their names. One that is a step off would be left out without a word, so
`fyrqo build`, `fyrqo dev` and `fyrqo check` say where it is and what the name is:

- **Files:** `+Layout.tsx`, an `about.tsx` or `about/page.tsx` that nothing imports, a folder `:id`, `src/hooks.tsx`,
  `src/middleware.ts`, `fyrqo.config.js`, and a job or channel in a folder of its own.
- **Exports:** `gaurd`, `laoder` or `ratelimit`, and `rateLimit` in a layout, which goes in the layout's `rules`.
- **What an export is:** a `rateLimit` without its `window`, a `+server.ts` without a method, a handler that returns
  `{ … }` instead of `json({ … })`, and `window` or `document` in code that a server runs.

The build stops where an access check would not run (`guard`, `before`, `handle`), where a rule has the wrong shape and
where an endpoint has no answer. It warns of the rest. `fyrqo dev` only warns, except for a rule or a `guard` of the wrong
shape: the app answers with that message until it is right.

## Route rules

How a route is served (its cache, rate limit, headers, CORS, body limit, timeout, response cache and prerendering) is
one set of rules, which you write at any of four levels:

```ts
// fyrqo.config.ts: by path, applied in order
export default defineConfig({
  rules: {
    '/**': { cache: 'no-cache' },
    '/api/**': { rateLimit: { limit: 100, window: 60 }, bodyLimit: 1_000_000, timeout: '10s' },
    '/feeds/**': { cache: { public: true, maxAge: 300 }, headers: { 'X-Robots-Tag': 'noindex' } },
  },
})
```

```ts
// src/routes/admin/+layout.tsx: everything below it, its endpoints too
export const rules = { cache: 'private', rateLimit: { limit: 20, window: 60, key: 'session' } }
```

```ts
// src/routes/api/upload/+server.ts: the route, and one of its methods
import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

export const rules = { timeout: '30s' }

export const POST = route(
  {
    body: s.object({ file: s.file({ maxBytes: 20_000_000, types: ['application/pdf'] }) }),
    rules: { bodyLimit: 20_100_000, cors: { origins: ['https://app.example.com'] } },
  },
  async (_ctx, { body }) => json({ bytes: body.file.size }),
)
```

The server's own limit comes before a route's, and is 10 MB. Files of 20 MB need both, so the config gets
`server: { limits: { bodyBytes: 20_100_000 } }`. `fyrqo dev` holds that limit as the built server does, and
`fyrqo routes` says which `bodyLimit` is above it. A serverless host has a limit of its own.

| Key | What | Default |
| --- | --- | --- |
| `cache` | `Cache-Control` when the handler sets none: a string, the directives as an object, `false` for `no-store`. One that keeps answers out of caches holds for errors too | pages `no-cache` |
| `rateLimit` | `{ limit, window, key }`: past `limit` requests per `window` seconds, a 429 before anything of the route runs | none |
| `headers` | Response headers by name; `null` removes one | none |
| `cors` | Cross-origin access in place of `cors()`'s; `false` turns it off | the [`cors()` plugin](/docs/plugins#built-in-plugins) |
| `bodyLimit` | Largest request body in bytes: a 413 above it (within `server.limits.bodyBytes`, which the server checks first) | none |
| `timeout` | Milliseconds (or `'30s'`) the route may take to answer: the 504 error page past it. Only the answer ends: a handler in TypeScript goes on to its end, the Rust server drops it at its next `await`. With `revalidate`, the render goes on and the next visitors get its copy | none |
| `revalidate` | The [response cache](/docs/caching#cached-routes-revalidate): `60`, or `{ after, every, stale, tags, query }` | none |
| `prerender` | Rendered at build time | `false` |

- **Precedence.** The config's path rules, then the layouts from the outside in, then the route (`+page` or
  `+server`), then the method (for a POST to a page, its `action`'s `route({ rules })`). The most specific level
  wins, key by key. `headers` merge by name.
- **[Plugins](/docs/plugins#rules)' keys.** A listed plugin with `rules` adds its own key, at these same levels with
  the same precedence; in the config's path rules a key must be a built-in one or name a listed plugin. The plugins
  run after the refusals below, just before the app's hooks and the guards.
- **`null` turns a key off** at any level: `rules: { rateLimit: null }` in a route frees it of the limit `/api/**`
  sets, and `headers: { 'X-Robots-Tag': null }` removes one header.
- **The handler still wins.** A header your code sets on its response (`setHeader` in a loader, a `+server.ts`
  response, hooks) is kept over every rule.
- **Shorthands.** `export const cache`, `rateLimit`, `revalidate` and `prerender` are the same as those keys of
  `rules` in the module (`rules` wins when both set one), and the `headers` option is a path rule's `headers`.
- **Paths** are written as in `headers`: a base path covers what is under it, `*` is one segment, and `**` is any
  number of segments (`'/**'`, `'/api/**'`, `'/docs/**/edit'`). Write other letters as they are: `'/über-uns'`.
- A rate limit counts per place it was written: the config path (`/api/**`), the layout (`admin/+layout`), the route.
  The config's `rateLimit` option still adds its own limits on top.
- At an address that does not exist, `rateLimit`, `bodyLimit` and `timeout` hold for the guards and hooks of
  [its folder](/docs/error-handling#what-a-refused-visitor-sees).
- **With the API's [security and versions](/docs/openapi#versions).** A request is refused in this order: the
  [trailing slash](#trailing-slashes) 308, a rate limit's 429, then under `api.securityCheck: 'enforce'` a missing
  credential's 401, then a [cross-site form post](/docs/security#cross-site-form-posts)'s 403, then a body limit's
  413, before any plugin, guard or hook runs. Rules and versions match the path without the trailing slash. The 401 comes first because both only read headers, and a caller that may not call the
  operation learns nothing of its limits, nor has a body without `Content-Length` read. An endpoint picked by its
  version header (`Api-Version: 2` at `/users`) has the rules of its version's route (`v2/+layout`, `v2/users/+server`,
  its method) over the config's rules for both paths, the one requested (`/users`) and its own (`/v2/users`), and its
  `timeout`'s 504 carries the operation's `Deprecation`, `Sunset` and `Vary`. A preflight has no version header, so it
  gets the CORS of the version a request without one would get (`api.version.default`).
- Both runtimes follow the same rules: the build resolves the levels once, and the Rust runtime gets them with the
  route.
- On the static adapter, `cache` and `headers` go into `_headers`; a rate limit is a build error (the paths would be
  open), and `cors`, `bodyLimit` and `timeout` are warnings naming the rule.

`fyrqo routes` prints the layouts that cover each endpoint, the [`summary`](/docs/openapi) of its methods, then each route's
effective rules, for its page and each method, and where each value came from:

```text
✓ /admin/users  page + endpoint
    layouts +layout, admin/+layout
    GET     List the users
    page    cache: private  ← admin/+layout
    GET     rateLimit: 20 per 60s by session  ← admin/+layout
    POST    bodyLimit: 1000000 bytes  ← /api/**
✓ /club/news    page
    page    revalidate: after 60s  ← club/news
    page    cache: private, no-cache  ← guard in club/+layout (for everybody: export const cache = 'public, max-age=0, s-maxage=60, …')
```

The last line is about a route with `revalidate` that only the server caches, because something
[may refuse a visitor](/docs/rendering#behind-a-guard-or-a-hook) before its answer. It says what, and the `cache` to
export when the answer is for everybody.

A rule export that is not a literal (computed from other values) is listed as such: it is known when the route runs.
The OpenAPI document shows each operation's rate limit (`x-rate-limit`, and the 429 with its `RateLimit` headers) and
its `Cache-Control`.

## Typed routes

`fyrqo dev`, `fyrqo build` and `fyrqo sync` write `.fyrqo/types/routes.d.ts`: every route id with its params, and the page, layout and endpoint modules behind it. Types take a route id and read the rest from the files:

| Type | What it is |
| --- | --- |
| `PageProps<'/blog/[slug]'>` | `data` from the page's `loader`, `form` from its `action`, `params`, `search` |
| `LayoutProps<'/blog'>` | `data` from the layout's `loader`, its `params` and `children` |
| `RequestContext<'/blog/[slug]'>` | The context of a loader, action or endpoint, with typed `params` and `search` |
| `RouteParams<'/[[lang]]/about'>` | `{ lang?: string }`: `[x]` is a `string`, `[[x]]` optional, `[...x]` a `string` (`''` when empty) |
| `RouteId`, `PageId`, `EndpointId` | Unions of the app's ids |

Edit a loader and `PageProps` follows; the file is only rewritten when routes are added, removed or renamed. The compiler checks that an id names the file it is in: `PageProps<'/blgo/[slug]'>` in `blog/[slug]/+page.tsx` is a build error with the line and the right id (`routes.checkIds: 'warn'` or `false` relaxes it).

The generic forms still work: `PageProps<Post>`, `RequestContext`, `LayoutProps`. `fyrqo migrate typed-routes` rewrites them to route ids.

### Links with `href()`

```tsx
import { href } from 'fyrqo'

<a href={href('/blog/[slug]', { slug: post.slug })}>{post.title}</a>
<a href={href('/search', {}, { search: { q: 'signals', page: 2 }, hash: 'results' })}>Search</a>
```

`href` takes a page or endpoint id and its params, checked by TypeScript: an unknown route, a missing param or an extra one is a type error. Params are URL-encoded: a `[param]` is one segment, so a `/` in its value becomes `%2F` (`href('/record/[id]', { id: 'a/b' })` is `/record/a%2Fb`, and `ctx.params.id` reads `a/b` back), while a `[...rest]` value keeps its slashes. `search` is written like `URLSearchParams` (arrays repeat the key, `undefined` is left out), and `hash` is appended. With `app.trailingSlash: 'always'` the path ends with the slash, so the link needs no redirect. Calls with literal arguments are inlined at build time, so a plain `href('/about')` costs nothing at runtime. A plain `<a href="/about">` still works.

### Search params

A page (or an endpoint) can export a schema for its query string. `ctx.search` and `props.search` are then parsed, defaulted and typed:

```tsx title="src/routes/search/+page.tsx"
import type { PageProps, RequestContext } from 'fyrqo'
import { s } from 'fyrqo/openapi'

export const search = s.object({
  q: s.string().optional(),
  page: s.integer().min(1).default(1),
})

export const loader = (ctx: RequestContext<'/search'>) => ({ offset: (ctx.search.page - 1) * 20 })

export default function Search({ data, search }: PageProps<'/search'>) {
  return <p>Page {search.page} for {search.q}, from {data.offset}</p> // search.page: number
}
```

Values are coerced from strings like `route()` queries (`?page=2` is the number `2`). By default a value that doesn't fit (`?page=0`, `?page=abc`) is dropped and its default applies, so a hand-edited URL still renders the page; set `routes.invalidSearch: '400'` to answer `400` with a problem response instead. Without a `search` export, `ctx.search` is `{}`; read `url.searchParams` as before. `href()` checks `search` against the same schema.

## Locales in the URL

With [`i18n`](/docs/i18n), routes are still written once, without a locale. The locale's prefix (`/es/pricing`), domain or query parameter is read before matching, so `src/routes/pricing/+page.tsx` serves `/pricing` and `/es/pricing`. Root-relative links and redirects follow the page's locale, `ctx.locale` holds it, and an unknown locale prefix (`/es-xx/…`) is a 404.

## Trailing slashes

`/about/` permanently redirects (308) to `/about`, so every page has exactly one URL. The `Location` is a path on the same site (`/about`, with the query kept), never a full URL, and leading slashes collapse to one, so `//example.com/` can't send anyone to another site.

`app.trailingSlash` picks the rule:

| Value | `/about/` | `/about` |
| --- | --- | --- |
| `'never'` (default) | 308 to `/about` | the page |
| `'always'` | the page | 308 to `/about/` |
| `'ignore'` | the page | the page |

```ts
// fyrqo.config.ts
export default defineConfig({ app: { trailingSlash: 'always' } })
```

Routes are matched without the slash in every mode, so `src/routes/about/+page.tsx` serves both forms and `ctx.url.pathname` is `/about`. With `'always'`, paths whose last segment has a dot (`/feed.xml`) and realtime channels keep no slash. With `'ignore'`, each page gets a `<link rel="canonical">` to the URL without the slash, unless it sets its own (with [`i18n`](/docs/i18n), its own canonical link already has no slash), so search engines index one URL.

With `'always'`, the static adapter writes the page to `about/index.html`, which every static host sends for `/about/`. `fyrqo preview` follows the rule too. The links that Fyrqo writes have the slash as well: the canonical and language links and the sitemap of [`i18n`](/docs/i18n), and the start page and offline pages of [`pwa`](/docs/pwa). The `url` that [`head`](/docs/head-seo) gets has it too, so a canonical link made of `url.pathname` names the page. Your own links stay as you write them. One without the slash works, with a redirect.

Prerendered pages follow the same rule on Fyrqo's servers (`fyrqo/serve` and the Rust server). On Cloudflare, `'always'` sets `assets.html_handling` to `force-trailing-slash`; Cloudflare can't serve both forms, so `'ignore'` keeps `drop-trailing-slash` for the static files. On Vercel, `'always'` adds a CDN route that sends prerendered pages to the URL with the slash, and the function applies the rule to everything else. Netlify and other static hosts decide for themselves.
