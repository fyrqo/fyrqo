---
'fyrqo': minor
---

A server in Duoryn answers endpoints that set cookies and headers by itself. `cookies.set('theme', theme, { maxAge: 3600 })`, `cookies.delete('theme')`, `ctx.setHeader('x-shop', name)` and `url.searchParams.has('q')` compile, with the same headers as on every other server. Until now such an endpoint stayed JavaScript, and its requests were passed on.
