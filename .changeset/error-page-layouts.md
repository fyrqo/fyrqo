---
"fyrqo": patch
---

An error page is drawn inside the layouts that let its visitor in. A layout with a `loader`, a `guard` or `before` hooks is drawn around an error page, and its `loader` runs, only for a request that it and the layouts around it let in. Both runtimes do the same.

What changes in an app:

- **A visitor whom a guard or hook of a folder refuses** gets the error page of a folder further out that lets them in. The status stays the same, and so does a redirect.
- **An address that does not exist** below a folder whose layouts have a `loader`, a `guard` or hooks: who that folder lets in gets its `+404`. Everybody else gets the one above it. What a guard or hook answers, such as a redirect, is not sent. The headers and cookies it sets are.
- **Each folder is asked for itself:** its guards and `before` hooks run as they would for a page in it, those of `src/hooks.ts` too, with the folder as `ctx.route.id` (`'/admin'`). So one request can run a guard more than once, for another folder each time. A guard or hook that refused the page itself is not asked again.
- **The rules of the folder come first** at an address that does not exist: `rateLimit`, `bodyLimit` and `timeout`. Past one of them no guard or hook runs, and the answer stays a 404.
- **A request that `handle`, a plugin or a `before` hook in `src/hooks.ts` refuses** gets an error page without layouts that have a `loader`, a `guard` or hooks. The same goes for addresses that do not exist in an app that has plugins with a `derive`, a `before` or a Rust half, because plugins run for routes only. The built-in plugins have none of these.
- **When no layout lets the visitor in,** the error page at the root is drawn on its own, without layouts.
- **An error page further out** is drawn with the `params` of its own folder: the loaders of its layouts get those, not the ones of the page the visitor asked for. At an address that does not exist, the error page gets them too: `params.team` in `teams/[team]`. There they were empty before. Who was let in gets the nearest error page with all the `params`, as before.
- **Which folder is nearest** goes by the files, not by the URL: the error page of a group such as `(shop)` is not drawn for a page of another group. At an address that does not exist, a folder with a fixed name (`admin`) comes before one with a param (`[org]`), as in routing.

**What to do:**

- Give a layout that shows private data a `guard`, in the same file or in a layout above it. The `guard` of a page does not protect what the layouts around it load, and a layout with none of the three is drawn for everybody.
- If a layout with public data (a menu, for example) should be around every error page, load that data in a component instead of the `loader`.

On the Rust runtime, a page asked for in a locale that `i18n.pages` does not list for it is an address that does not exist, as on the TypeScript runtime: its 404 page is chosen by the address.
