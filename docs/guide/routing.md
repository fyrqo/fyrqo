---
title: Routing
description: File-based routes with pages, nested layouts, dynamic params, rest params, groups, endpoints, error and 404 pages, typed route ids, href() and search params.
section: Core concepts
order: 1
---

# Routing

Routes are folders under `src/routes`. Files whose names start with `+` define what a folder does.

| File | Purpose |
| --- | --- |
| `+page.tsx` | The page at this URL |
| `+layout.tsx` | Wraps this folder's pages and every page below it |
| `+server.ts` | An endpoint: `GET`, `POST`, … functions that return a `Response` |
| `+error.tsx` | Error page for this folder and below. See [Error handling](/docs/error-handling) |
| `+404.tsx` | Not-found page for this folder and below |
| `+loading.tsx` | Placeholder while a page in this folder loads. See [Loading states](/docs/loading-states) |

```bash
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
| `revalidate` | Seconds, or `{ after, every, stale, tags }`: cache the page and refresh it ([Cached and refreshed](/docs/rendering#cached-and-refreshed-revalidate)) |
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

Layouts nest from the routes root down. They can also export `loader` and `head`. A page's `head` overrides its layouts' values. A layout's id is its folder, route groups kept: `LayoutProps<'/(app)'>`.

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

`href` takes a page or endpoint id and its params, checked by TypeScript: an unknown route, a missing param or an extra one is a type error. Params are URL-encoded: a `[param]` is one segment, so a `/` in its value becomes `%2F` (`href('/record/[id]', { id: 'a/b' })` is `/record/a%2Fb`, and `ctx.params.id` reads `a/b` back), while a `[...rest]` value keeps its slashes. `search` is written like `URLSearchParams` (arrays repeat the key, `undefined` is left out), and `hash` is appended. Calls with literal arguments are inlined at build time, so a plain `href('/about')` costs nothing at runtime. A plain `<a href="/about">` still works.

### Search params

A page (or an endpoint) can export a schema for its query string. `ctx.search` and `props.search` are then parsed, defaulted and typed:

```tsx title="src/routes/search/+page.tsx"
import type { PageProps, RequestContext } from 'fyrqo'
import { s } from 'fyrqo/openapi'

export const search = s.object({
  q: s.string().optional(),
  page: s.integer().min(1).default(1),
})

export const loader = ({ search }: RequestContext<'/search'>) => find(search.q ?? '', search.page)

export default function Search({ data, search }: PageProps<'/search'>) {
  return <p>Page {search.page} of results for {search.q}</p> // search.page: number
}
```

Values are coerced from strings like `route()` queries (`?page=2` is the number `2`). By default a value that doesn't fit (`?page=0`, `?page=abc`) is dropped and its default applies, so a hand-edited URL still renders the page; set `routes.invalidSearch: '400'` to answer `400` with a problem response instead. Without a `search` export, `ctx.search` is `{}`; read `url.searchParams` as before. `href()` checks `search` against the same schema.

## Locales in the URL

With [`i18n`](/docs/i18n), routes are still written once, without a locale. The locale's prefix (`/es/pricing`), domain or query parameter is read before matching, so `src/routes/pricing/+page.tsx` serves `/pricing` and `/es/pricing`. Root-relative links and redirects follow the page's locale, `ctx.locale` holds it, and an unknown locale prefix (`/es-xx/…`) is a 404.

## Trailing slashes

`/about/` permanently redirects (308) to `/about`, so every page has exactly one URL. The `Location` is a path on the same site (`/about`, with the query kept), never a full URL, and leading slashes collapse to one, so `//example.com/` can't send anyone to another site.
