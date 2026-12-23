---
"fyrqo": patch
---

With `sourcemap`, the server's stack traces lead to your own files and lines.

Changes (Servers): the file that an adapter writes has a source map now. Only `dist/server/app.js` had one, which no adapter runs, so an error reporter showed no line or a wrong one. The map is next to the file for Bun, Node, Deno and Cloudflare Workers. Bun and Deno use it for their logs, Node with `--enable-source-maps`.

Changes (Hosts): for Cloudflare Pages, Vercel, Netlify and AWS Lambda, the map is in `dist/sourcemaps/server/`. These hosts get the whole folder of a function, and the map is not for them. See [Errors](/docs/error-handling).

**What to do:** if you upload source maps to an error reporter, upload these instead of `dist/server/app.js.map`.
