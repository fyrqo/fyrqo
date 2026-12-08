# @fyrqo/server

`createHandler(app)` turns routes into a web-standard `(Request, platform?) => Promise<Response>` that runs on any runtime or host.

It provides:
- loaders, actions (with an origin check) and endpoints
- head merging
- CSS inlining, Speculation Rules and View Transitions
- security headers and `Cache-Control`

Helpers: `redirect()`, `error()`, `json()` (also exported from `fyrqo/server`).

`@fyrqo/server/runtime` holds the SSR helpers that compiled code imports.
