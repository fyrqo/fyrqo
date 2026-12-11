---
'fyrqo': patch
---

Fixes from an external audit of the client runtime and release tooling:

- An effect that throws no longer stays dirty and blocks later updates; other queued effects still run.
- `store()`: writes apply in order, a load that finishes after a write no longer overwrites it, and a store switched off drops its stored copy.
- Client navigation submits `multipart/form-data` forms as multipart (`formenctype` included) and leaves `text/plain` forms to the browser.
- The PWA worker never caches `no-store` or `private` responses, in precache as well as at runtime.
- An island removed while its code loads is not hydrated afterwards.
- Head merging during client navigation keeps the next page's element order and reuses unchanged elements.
- A page under its own path rules for `Content-Security-Policy` or another document policy is reached by a full page load, so the browser applies its policies. Prefetched pages expire from memory, a `no-store` page is never kept, and posting a form drops them all.
