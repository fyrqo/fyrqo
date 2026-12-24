---
"fyrqo": patch
---

Changes (API): the [typed client](https://www.fyrqo.com/docs/openapi#typed-client) asks for what the schemas of an endpoint take. A field with a default may be left out of a query or a body, a field that a library's schema transforms has its type from before that, and a query with a required field must be given. The client asked for what the handler gets: `limit` although it has a default, a `Date` where the endpoint reads a text. A call without a required query field compiled and got a 400.

**What to do:** TypeScript names the calls without a required query field. They got a 400 before.

Changes (API): in a handler of `route()` or `implement()`, a body field with a default is always set in the types too, as in `query` and `params`.

Changes (API): an endpoint that implements a contract and can also answer `problem()` is typed for the client, which got `unknown`.

Changes (API): in such an endpoint too, `tsc` stops with `error TS2345` at a handler whose json() is not the contract's body (TS2322 where the handler is a single expression). Only the development server found the wrong body.

**What to do:** where TypeScript names such a handler, give the value in its `json()` the type of the contract, for example `const roles: Infer<typeof User>['roles'] = ['viewer']`. Without it, `roles` is a `string[]`, which a list of `s.enum([…])` does not take.

Changes (API): the typed client types a route id (`/api/users/[id]`) from the endpoint's module alone. With the OpenAPI document on, the types of the last build came first: the same code could pass on one machine and fail on another, and an endpoint without `responses` was `unknown`. A path with `{id}` has the types of the last build, as before. `fyrqo sync` and `fyrqo build` remove `.fyrqo/types/api.d.ts` when the app has no document any more.

Changes (API): the `ctx` of a handler in `route()` or `implement()` can name its route, `(ctx: RequestContext<'/teams/[id]'>, { body }) => …`, as that of a plain handler can. `ctx.locals` then has what the `before` hooks of the layouts and of the file return. It was `unknown` there.
