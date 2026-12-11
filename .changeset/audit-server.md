---
'fyrqo': patch
---

Fixes from an external review of the server, data and deployment code, in the TS and Rust runtimes alike:

- Reading an expired SQLite `ctx.kv` key no longer erases a value written for it meanwhile.
- ISR never stores a page marked `private` or `no-store` (a page's `cache`, or a loader's `ctx.setHeader`). On Rust, regenerated pages keep the request's locale and typed `search`.
- A page and an endpoint at one URL send `Vary: Accept`, so caches keep the HTML and the JSON apart.
- Static files: `If-Range` with a weak ETag sends the whole file (a matching `Last-Modified` date still resumes), and `HEAD` ignores `Range`.
- The AWS Lambda adapter keeps already-encoded (gzip…) bodies intact.
- The Vercel adapter applies `security`, `headers` and `server.static` to files served from its CDN too.
- `fyrqo build` refuses an `outDir` that would delete the project, `srcDir` or `publicDir`; the static adapter's `dir` must be inside `outDir`.
- A realtime client with more than 1 MiB of unsent frames is disconnected (it reconnects) instead of growing the server's memory.
