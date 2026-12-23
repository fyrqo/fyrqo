---
'fyrqo': patch
---

`createContext({ route: '/blog/[slug]', params: { slug: 'hello' } })` of `fyrqo/test` now fits a loader, an action or an endpoint that names its route (`RequestContext<'/blog/[slug]'>`): `params`, `search` and `locals` have the types of that route. TypeScript refused such a call until now.
