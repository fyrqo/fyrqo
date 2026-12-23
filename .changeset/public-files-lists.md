---
"fyrqo": patch
---

Changes (Servers): a file of `public/` is served, whatever `backend.routes` lists. A server for `/api` alone answered 404 for a file without an ending (`apple-app-site-association`) and for an `.html` one (`google1a2b3c.html`). Both runtimes. Where a dynamic page of the build has the address as well (`[...path]`), such a file still counts as that page, and the lists decide.
