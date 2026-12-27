---
'fyrqo': minor
---

A server in Duoryn answers endpoints that set cookies by itself. `cookies.set('theme', theme, { maxAge: 3600 })`, `cookies.delete('theme')` and `url.searchParams.has('q')` compile, with the same header as on every other server. Until now such an endpoint stayed JavaScript, and its requests were passed on.
