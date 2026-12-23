---
"fyrqo": patch
---

Changes: every file of `public/` is served, whatever `backend.routes` lists. A server for `/api` alone answered 404 for a file without an ending (`apple-app-site-association`) and for an `.html` one (`google1a2b3c.html`). Both runtimes.
