---
title: Routing
description: File-based routes with pages, nested layouts, dynamic params, rest params, groups, endpoints, and error and 404 pages.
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

When several routes match, static segments win over `[params]`, params over `[[optional]]` ones, and those over `[...rest]`. A missing optional segment is left out of `params` (`params.lang` is `undefined` at `/about`).

To run code for every request (auth, headers, redirects), see [Middleware](/docs/middleware).

## Pages

```tsx title="src/routes/blog/[slug]/+page.tsx"
import type { PageProps, RequestContext } from 'fyrqo'
import { notFound } from 'fyrqo/server'
import { getPost, type Post } from '../../../lib/posts.ts'

export const loader = async ({ params }: RequestContext) => {
  const post = await getPost(params.slug ?? '')
  if (!post) throw notFound('Post not found')
  return post
}

export const head = ({ data }: { data: Post }) => ({ title: data.title, description: data.excerpt })

export default function PostPage({ data }: PageProps<Post>) {
  return <article innerHTML={data.html} />
}
```

A page module can export:

| Export | |
| --- | --- |
| `default` | The page component: receives `{ data, params, url, form }` |
| `loader` | Loads data on the server; runs in parallel with layout loaders |
| `action` | Handles form `POST`s ([Loaders & actions](/docs/data-loading)) |
| `head` | `{ title, description, meta, links }` or a function of `{ data, params, url }` |
| `cache` | `Cache-Control` for the HTML (default `no-cache`) |
| `prerender` | `true`: render once at build time and serve the file ([Rendering modes](/docs/rendering)) |
| `revalidate` | Seconds: cache the page and refresh it in the background ([ISR](/docs/rendering#isr-incremental-regeneration)) |
| `entries` | Params to prerender for a dynamic route |
| `ssr` | `false`: render the page in the browser only ([Client-only pages](/docs/rendering#client-only-pages)) |

## Layouts

```tsx title="src/routes/+layout.tsx"
import type { LayoutProps } from 'fyrqo'

export default function Layout(props: LayoutProps) {
  return (
    <>
      <header>…</header>
      <main>{props.children}</main>
    </>
  )
}
```

Layouts nest from the routes root down. They can also export `loader` and `head`. A page's `head` overrides its layouts' values.

## Trailing slashes

`/about/` permanently redirects (308) to `/about`, so every page has exactly one URL.
