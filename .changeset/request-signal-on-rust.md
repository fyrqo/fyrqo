---
'fyrqo': patch
---

On the Rust server, a `fetch` with `signal: ctx.request.signal` now ends when the visitor leaves in every request, also in one that itself runs to its end. It fails with an `AbortError`, as on the TypeScript servers, and that is not reported as an error of your app.
