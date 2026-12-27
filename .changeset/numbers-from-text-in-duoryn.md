---
'fyrqo': minor
---

Endpoints that read a number compile to Duoryn: `Number(text)`, `parseInt(text)`, `parseInt(text, 10)` and `parseFloat(text)`, with JavaScript's results for blanks, `0x1f`, `1e400` and texts that are no numbers. `Number(url.searchParams.get('page') ?? 1)` kept an endpoint in JavaScript until now.
