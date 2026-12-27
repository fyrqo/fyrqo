---
'fyrqo': minor
---

A server in Duoryn answers more endpoints itself: those that name headers (`json(data, { headers: { 'cache-control': 'no-store' } })`), answer with a text or nothing (`new Response('ok')`), redirect, or read a cookie with `cookies.get('theme')`. Until now such a route stayed with the JavaScript beside it.

`a % b` of whole numbers takes about half the time in Duoryn.
