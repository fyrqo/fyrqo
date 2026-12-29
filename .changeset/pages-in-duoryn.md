---
"fyrqo": minor
---

Changes (Languages): `fyrqo build --runtime duoryn` compiles pages to Duoryn too, and the program answers them without Bun. The HTML is the same as from the other runtimes, to the byte.

- A page is compiled with its layouts, `loader`, `head` and components. The build names each page that stays JavaScript, with the line and the reason: islands, `<Suspense>` and spread attributes have no Duoryn form yet.
- Pages and endpoints may name parts of the request, as in `const { id } = ctx.params` or `({ url: { searchParams } })`, and may use `url.search` and `encodeURIComponent()`. These sent an endpoint to the JavaScript before.
- An answer whose header was made from a cookie says `private`, as on the other runtimes.

Changes (Servers): a server in Duoryn keeps the app's small files in memory: up to 64 KB each, in a sixty-fourth of the memory at most. It still looks at the file on the disk for each request.
