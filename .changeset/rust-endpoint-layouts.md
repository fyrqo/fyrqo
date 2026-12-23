---
"fyrqo": patch
---

An `#[fyrqo::api]` endpoint now has the layouts of its folder in `src/routes`, as a `+server.ts` there has: their `guard`, `rules`, `before`, `after` and `docs`. Its folder is the deepest one whose URL its path begins with. The folder may be in a route group (`/dash/stats` in `(app)/dash`) and may name a parameter differently (`/orgs/[org_id]/members` in `orgs/[orgId]`). `fyrqo routes` and the MCP server's `routes` tool list the layouts of each endpoint.

What changes in an app with Rust endpoints:

- Run `fyrqo routes` and read which layouts cover each endpoint. The guards, rules (rate and body limits, cache, prerendering) and hooks of those layouts now apply to it.
- A route has the parameter names of its folder. With `orgs/[orgId]`, the endpoint is `/orgs/[orgId]/members` in the typed client, the OpenAPI document, `routes.rs` and `ctx.route.id`. Change the calls that used the function's name. The function keeps its own argument.
- Hooks in `src/hooks.ts`, plugins and Rust hooks see the folder's names too. Update what reads `ctx.params` or compares `ctx.route.id`: an access check for `/orgs/[org_id]/members` has to look for `/orgs/[orgId]/members` and read `ctx.params.orgId`.
- The build stops when another folder matches the URL too and has a `guard` or a `before` hook that would not cover the endpoint. That is a folder in another group, or a `[[name]]` or `[...name]` folder, which cannot hold a Rust endpoint. When that layout has only `rules`, `after` or `docs`, the build warns and goes on. Both messages say what to write:
  - To choose a group, name it in the path: `#[fyrqo::api(GET, "/(app)/dash/stats")]`. The URL does not change.
  - For endpoints that need none of those layouts, add `src/routes/(api)/+layout.ts` with `export {}` and write `#[fyrqo::api(GET, "/(api)/api/items")]`.
- A page and a Rust endpoint at one URL are one route, also when the page is in a group or names a parameter differently.
- `/orgs/[org_id]/members/[id]` is not in the folder `orgs/[id]`, since its route would have two parameters called `id`. It is served as before. If a layout of that folder has a `guard` or a `before` hook, the build stops: give the last `[id]` and its argument another name.

An endpoint that `backend.routes` leaves out neither stops the build nor warns. The attribute refuses a malformed path when the crate compiles.
