---
'fyrqo': minor
---

Route rules (RFC 0019 §7): one model for `cache`, `rateLimit`, `headers`, `cors`, `bodyLimit`, `timeout`,
`revalidate` and `prerender`, at four levels: `rules` in the config by path, `export const rules` in a layout (for
everything below it), a page or an endpoint, and `rules` in one method's `route()`. The most specific level wins per
key, `null` turns a key off, and what a handler sets on its response still wins. `export const cache`, `rateLimit`,
`revalidate`, `prerender` and the `headers` config keep working as shorthands. Paths take `**` (any number of
segments). `revalidateTag()` can also purge a CDN by tag, only when the app asks: `app.cdn: { host }` for Cloudflare,
Vercel or Netlify (credentials from environment variables, both runtimes), or `cdn` in `src/hooks.ts` with the app's
own purge for any other CDN (TypeScript runtime). Tagged answers then carry the tag header. `fyrqo routes` prints each route's
effective rules and where each came from; the OpenAPI document shows rate limits and `Cache-Control` per operation.
On the static adapter a rate limit is a build error, and the other server-only rules are warnings. With `api.version`,
an endpoint picked by its version header has its version's route rules (and the path rules of the URL requested), and
a preflight gets the CORS of the version a request without the header would get; with `api.securityCheck: 'enforce'`,
a missing credential's 401 comes after a rate limit's 429 and before a body limit's 413. Both runtimes.
See [Route rules](https://www.fyrqo.com/docs/routing#route-rules).
