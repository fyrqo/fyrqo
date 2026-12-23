---
"fyrqo": patch
---

Changes (Languages): the rules and route lists of a page count for its prerendered files in every language. A path in
`headers`, `rules` or the route lists names a page by its route: `/docs` covers `/es/docs` and
`/es/documentacion` too. Before, this held for rendered pages only. The file of a translated page was sent
without the page's headers and `cache`, and a page that `FYRQO_ROUTES_EXCLUDE` leaves out was still served
in the other languages. This is so on the Bun, Node, Deno and Rust servers, in `fyrqo preview`, and in
what the build writes for static hosts, Cloudflare, Netlify and Vercel.

**What to do:** nothing. A rule you wrote for such an address yourself (`'/es/docs'`) can go. The build warns
when `_headers` gets more than the 100 rules Cloudflare reads.

On Cloudflare:

- `runWorkerFirst: 'routes'` runs the Worker first for a page in every language. It also works for an app
  with a route like `/[slug]` at the top, and for one with more than 100 patterns: files that no route
  answers stay with Cloudflare. Before, Cloudflare refused the first at the deploy, and the second lost
  its scripts and styles.
- Pages with `routing: 'query'` or `'none'`: a prerendered page opens in the reader's language. Before, it
  led to a 404. A folder of files at a translated address no longer hides the routes there.
