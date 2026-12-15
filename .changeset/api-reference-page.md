---
'fyrqo': minor
---

The API reference page (`api.docs`) is rebuilt as Fyrqo's own (RFC 0031 §7). Operations sit in groups that nest to
any depth: by route folder, by tag (`api.docs.groups: 'tags'`), or named with `route({ group })` or a `docs` export in
a route file or a layout, which covers everything below it (`group`, `order`, `description`, `hidden`, `status`). A
lifecycle per operation and group (`status: 'live' | 'beta' | 'experimental' | 'retired'`, a `successor`, and
`route({ deprecated, sunset })`'s dates) shows as badges, banners with the deprecated-since and sunset dates and the
time left, and a status filter. Path versions get a switcher and a changelog between versions with breaking changes
marked; with `api.version`, each versioned operation shows the header that reaches it. "Try it" builds the request
from the schema, picks the environment from `servers`, takes a credential per `api.security` scheme once (kept in
`sessionStorage`, sent only with the operations that name it) and shows the real response. Code samples (curl,
`fetch`, `createClient`), rate limits and `Cache-Control` from route rules, webhooks, a schemas section, permalinks,
search, light and dark mode, and `api.docs.clients` for other services' documents with a service switcher. The
document carries it all as `x-fyrqo-*` fields. Server-rendered, with about 3.9 kB of script (gzip); the page follows
`app.trailingSlash`. `api.docs.groups` now defaults to `'folders'`.
