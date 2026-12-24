---
"fyrqo": patch
---

Changes (Servers): the file of a prerendered `GET` endpoint is sent with the headers its answer had: the type, `Cache-Control` and the ones you set. An endpoint without an ending (`/api/plans`) was sent as `application/octet-stream`, so the typed client returned a `Blob` in production where development gave the data, and a browser downloaded a feed at `/feed`. Both runtimes. On hosts that send the files themselves the build writes the headers as rules, and the static adapter says which endpoints a host without such rules (GitHub Pages) can't tell the type of. The cached copy of an endpoint with `revalidate` starts with them too. Cookies, `ETag` and `Vary` are left out.

Changes (Servers): a prerendered feed is sent with the `Content-Type` that its endpoint gave it, such as `application/rss+xml`. It was `application/xml`, by the ending of its file.

Changes (Hosts): the `_headers` file that a build writes for Cloudflare, Netlify and static hosts has a rule for each prerendered endpoint, with its `Content-Type` and the headers you set there.

Changes (Build): a Rust build renders the first copy of an endpoint with `prerender` and `revalidate` too, as a TypeScript build does: until now its first visitor waited for it. One that fails ends the build. A binary answer (a picture) with `revalidate` is no longer written into the cache's first copies, where it was kept as text and broken.

Changes (Servers): a deployment that leaves a route out (`--exclude`, `FYRQO_ROUTES_EXCLUDE`) no longer sends the file of a prerendered endpoint with an ending, such as `/internal/data.json`. Pages and endpoints without an ending were left out before.
