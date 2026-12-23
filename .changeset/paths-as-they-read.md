---
"fyrqo": patch
---

Changes (Requests): a path in `headers`, `rateLimit`, `rules` and `backend.routes` holds however a request escapes its address, on both runtimes. A rule for a folder with other letters, written like the folder (`/café`), did nothing: no limit, no headers, not even `exclude`; only `/caf%C3%A9` worked. A rule for `/users/@me` now covers `/users/%40me` as well, and one for `/api/internal` a param with an encoded or a second slash (`/api/internal%2Fx`, `/api//internal/x`), which a catch-all route may read as `internal/x`. `include` takes no such address in.

**What to do:** look through these options for a path with letters outside of ASCII: it takes effect now.

Changes (Hosts): the header rules and routes that the build writes for Cloudflare, Netlify and Vercel have a path with letters outside of ASCII as browsers send it: `/caf%C3%A9` for `/café`.
