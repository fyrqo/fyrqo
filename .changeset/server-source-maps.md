---
"fyrqo": patch
---

With `sourcemap`, the server's stack traces lead to your own files and lines.

Changes (Servers): with `sourcemap`, the server file that an adapter writes has a source map. Only `dist/server/app.js` had one, which no adapter runs, so an error reporter showed no line or a wrong one. The map is next to the file for Bun, Node, Deno and Cloudflare Workers. Bun and Deno use it for their logs, Node with `--enable-source-maps`.

**What to do:** if you upload source maps to an error reporter, upload this one, such as `dist/index.js.map`, instead of `dist/server/app.js.map`.

Changes (Hosts): with `sourcemap`, the map of the server file for Cloudflare Pages, Vercel, Netlify and AWS Lambda is in `dist/sourcemaps/server/`. These hosts get the whole folder of a function, and the map is not for them. See [Errors](/docs/error-handling).

**What to do:** if you upload source maps to an error reporter, upload the one in that folder instead of `dist/server/app.js.map`.
