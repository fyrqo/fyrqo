---
"fyrqo": patch
---

Changes (Pages): the type of a route's context, such as `RequestContext<'/account'>`, fits where any route's is wanted, for instance in a helper `requireUser(ctx: RequestContext)`. TypeScript refused it with `Type 'unknown' is not assignable to type '"/account"'`.

Changes (Pages): TypeScript checks apps with 320 routes and more. In those, a `route()` handler and a hook that reads `ctx.route.id` were an error, `Expression produces a union type that is too complex to represent`.
