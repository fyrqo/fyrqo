---
'fyrqo': patch
---

`fyrqo dev` and `fyrqo build` warn when `src/hooks.ts`, or a file it imports, compares `url.pathname` in an app with
locale prefixes or translated addresses. A page has several addresses there, and such a check sees only the one it
names. Protect a section with a `guard` in its `+layout`, or compare `ctx.route.id` in a `before` hook.

The guide's access samples now do the same. If you copied one from "Middleware", or from "Security schemes" in "OpenAPI
& validation", compare your app with the new one: a section is protected by a guard, and an API answers only after it
has verified a token or a key.

The OpenAPI document and the API reference page are not routes: no guard and no `before` hook runs for them. To close
them, compare `ctx.url.pathname` in `handle`. "The reference page" in "OpenAPI & validation" has the code, and the
warning leaves such a check out.
