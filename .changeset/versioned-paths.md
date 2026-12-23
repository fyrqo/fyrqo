---
'fyrqo': patch
---

Changes (API): with `api.version`, an endpoint keeps the rules written for its own path when a header or the default
version picks it. `/v2/users` answers a request for `/users` with `Api-Version: 2`. The config's `rules`, `rateLimit`
and `headers` for `/v2/users` (or `/v2/**`) now hold for that request too, next to those for `/users`, on both
runtimes. A rate limit counts all requests to the endpoint together, and a CORS preflight for `/users` gets the CORS
written for the path of the default version.

**What to do** in an app with `api.version`: read your rules for versioned paths once more. Requests that name their
version in the header, or not at all, can now get a 429, a `bodyLimit`, a `timeout`, `Cache-Control`, CORS or a
header from a rule for a versioned path. When rules for both paths set the same thing, the one written last wins. A
rule for `/users` alone still does not hold for a request to `/v2/users`: write it for the versioned path.

`ctx.route.id` is there in `handle` too: the route that will answer (`/v2/users` for both addresses, `/blog/[slug]`
behind any locale prefix), or `null` for a 404. Use it, not `ctx.url.pathname`, to decide by endpoint. A test that
makes a `HookContext` by hand needs a `route`.

On the Rust runtime, a malformed parameter (`/users/%E0`) of an endpoint that the version picked is a 400, as on the
TypeScript runtime. It was a 404.
