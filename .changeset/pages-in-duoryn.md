---
"fyrqo": minor
---

Changes (Languages): `fyrqo build --runtime duoryn` compiles pages to Duoryn too, and the program answers them without Bun. The HTML is the same as from the other runtimes, to the byte.

- A page is compiled with its layouts, `loader`, `head` and components. The build names each page that stays JavaScript, with the line and the reason: `<Suspense>` and spread attributes have no Duoryn form yet.
- An [island](https://www.fyrqo.com/docs/islands) in such a page, with its children, is drawn with the first values of its signals and computed values, and starts in the browser as before. A page may be an island itself. `signal.peek()` of an island also compiles to Rust now.
- Pages and endpoints may name parts of the request, as in `const { id } = ctx.params` or `({ url: { searchParams } })`, and may use `url.search`, the other parts of the address such as `url.href` and `url.origin`, and `encodeURIComponent()`. These sent an endpoint to the JavaScript before.
- An answer whose header was made from a cookie says `private`, as on the other runtimes.
- `security.report`, which the preset `strict` of `securityHeaders()` turns on, no longer sends all routes of an app to the JavaScript. Pages with a script of their own, and those that set a header the report compares, still go there.

Changes (Requests): `before` and `after` in `src/hooks.ts` compile to Duoryn as well, with `ctx.locals`, `ctx.requestId`, `ctx.route.id` and the headers of the answer. An app with such hooks had all of its routes answered by the JavaScript, and so had one with `init`: that still runs in the JavaScript, and the program waits for it. `handle` and `codecs` keep all routes there.

Changes (Servers): route rules with `headers`, `cors`, `bodyLimit` or the `cache` of an endpoint hold in a server in Duoryn too, at every level. A header rule for some paths, or `cors()`, had all routes of the app answered by the JavaScript.

Changes (API): an endpoint in Duoryn may be the implementation of a contract (`implement()`), and may send back its whole checked body, parameters or query, as in `json(body)`. Where a visitor sends fields that the schema does not name, the JavaScript answers, so that they are shown as on the other runtimes.

Changes (Languages): endpoints and loaders with `fetch()` and `ctx.platform.env` compile to Duoryn. The program makes these calls itself, with the rules of `server.fetch`, and a call that waits holds up no other request. JSON that gets a type (`const user: User = await answer.json()`) is checked, and JSON without one can be passed on. An endpoint may also answer with a list of values of different kinds, as in `json([1, 'a', null])`.

Changes (Servers): a server in Duoryn keeps the app's small files in memory: up to 64 KB each, in a sixty-fourth of the memory at most. It still looks at the file on the disk for each request.
