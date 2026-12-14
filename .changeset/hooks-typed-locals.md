---
'fyrqo': minor
---

Hooks, the rest of RFC 0019 §6, on both runtimes:

- **Typed `locals`.** What a `before` hook returns in `{ locals }` is typed for what runs after it, with no cast:
  `src/hooks.ts`'s on every context, a layout's on the routes below it, a route's on that route
  (`RequestContext<'/x'>`), a method's (`route({ before })`) on its handler. `fyrqo sync` writes it into
  `.fyrqo/types/routes.d.ts` (the new `HooksFile`, and every route's layouts). `RouteLocals<'/x'>` and
  `HookLocals<typeof hook>` name them; `sequence(a, b)` keeps them.
- **`ctx.route.id`**: the matched route's id (`'/blog/[slug]'`) in every hook, guard, loader, action and endpoint,
  the same on both runtimes; `null` where no route matched; a channel's path on a channel connection. Hooks get
  `HookRequestContext`, whose `route.id` is always set. `createContext({ route })` sets it in tests.
- **Hooks on channel connections**: opening a channel connection runs `src/hooks.ts`'s `before`, then the
  `before` a channel module exports. One can refuse the connection or add to `conn.locals`.
- **`#[fyrqo::before]` and `#[fyrqo::after]`**: hooks written in a Rust crate, named in any list from TS
  (`import { tenant } from 'rust:server'`). The Rust runtime calls them directly, the TS runtime through the addon
  or Wasm build, with the context as JSON.
- `fyrqo/server` exports `background`, `sequence`, `Before`, `After` and `BeforeResult`, as the docs said.
