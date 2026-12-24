---
"fyrqo": patch
---

Changes (API): the `ctx.locals` of an endpoint has the types of what the `before` hooks of the layouts above it return, as the `ctx.locals` of a page has. The hooks ran for the endpoint before too; only their types were missing after `fyrqo sync`.

Changes (API): `href()` and the typed client take a query for a page or an endpoint without a `search` schema. The type checker refused every query there.
