---
'fyrqo': minor
---

A server in Duoryn answers more endpoints itself: those that name headers (`json(data, { headers: { 'cache-control': 'no-store' } })`), answer with a text or nothing (`new Response('ok')`), redirect, or read a cookie with `cookies.get('theme')`. Until now such a route stayed with the JavaScript beside it.

What only counts in a function (`i++`, the position in a list, its length) is a whole number in Duoryn now. A loop that counts and uses `%` takes a fifth of the time, and `a % b` of other whole numbers about half.
