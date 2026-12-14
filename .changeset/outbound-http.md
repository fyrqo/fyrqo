---
'fyrqo': minor
---

`fetch` in loaders, actions, endpoints and hooks works on both runtimes (RFC 0025), as the Fetch standard describes
it for servers: redirects followed, no cookie jar, no CORS, a body read once, `signal` ends the call. The Rust build
accepts `await fetch(url, { method, headers, body, signal })` with `ok`, `status`, `statusText`, `headers.get()`,
`await res.text()` and `await res.json()`, and `await Promise.all([...])` over awaited calls runs them at once; any
other form stops the build and says what to write. `server.fetch` bounds every call the same way on both runtimes
(`timeoutMs` 10 s, `responseBytes` 5 MB, `redirects` 5, `connectionsPerHost` 64, an optional `allow` list of
hosts), with the same errors. The Rust server has one pooled client per process (keep-alive per origin, HTTP/2 by
ALPN, rustls with Mozilla's roots), put in the binary only when the app calls `fetch`; Workers send through
Cloudflare's own `fetch`.
