---
"fyrqo": patch
---

The build also warns about path checks in an API whose version a header may name.

Changes (Build): with `api.version`, an endpoint such as `/v1/admin/users` also answers at `/admin/users`. `fyrqo dev` and `fyrqo build` print a warning when `src/hooks.ts`, or a file it imports, compares `url.pathname` with something that holds for one of the two addresses only. A `guard` in the section's `+layout` covers both, as does comparing `ctx.route.id`.
