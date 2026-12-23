---
"fyrqo": patch
---

Changes (Servers): the file of a prerendered `GET` endpoint is sent with the headers its answer had: the type, `Cache-Control` and the ones you set. An endpoint without an ending (`/api/plans`) was sent as `application/octet-stream`, so the typed client returned a `Blob` in production where development gave the data, and a browser downloaded a feed at `/feed`. Both runtimes. On hosts that send the files themselves the build writes the headers as rules, and the static adapter says which endpoints a host without such rules (GitHub Pages) can't tell the type of. The cached copy of an endpoint with `revalidate` starts with them too. Cookies, `ETag` and `Vary` are left out.

Changes (Servers): a deployment that leaves a route out (`--exclude`, `FYRQO_ROUTES_EXCLUDE`) no longer sends the file of a prerendered endpoint with an ending, such as `/internal/data.json`. Pages and endpoints without an ending were left out before.
