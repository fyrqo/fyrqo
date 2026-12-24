---
"fyrqo": minor
---

`revalidate` takes `query`: the query parameters that make a cached copy of their own. With `{ after: 300, query: ['page', 'sort'] }`, `/news?page=2&utm_source=mail` gets the copy of `/news?page=2`, in whatever order the visitor sent them. The render for the cache sees these parameters alone in `ctx.url` and `ctx.search`. `query: []` keeps one copy. Without `query` each query string has its own copy, as before. Both runtimes. On Netlify and in Vercel's `isr.pages` the CDN counts the same parameters.
