---
"fyrqo": minor
---

`ctx.path` is the path that Fyrqo finds a route by, the same for each address of a page. It has the source language's names, no language prefix, no slash at the end and no needless escapes: `/es/precios`, `/%70ricing` and `/pricing` give `/pricing`. Hooks, guards, loaders, actions, endpoints and the `before` hooks of a channel have it, on both runtimes. `ctx.url` stays the address that was asked for, with its language and its names. In tests, `createContext({ url, path })` sets it.

Changes (Requests): `path` is a name of `ctx` now, so a plugin whose `derive` returns `path` fails with `which ctx already has`.

**What to do:** give that value another name. A test that writes a `RequestContext` by hand needs a `path` too, `createContext()` has one.
