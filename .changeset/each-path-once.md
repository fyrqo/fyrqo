---
"fyrqo": patch
---

Changes (Hosts): the `_headers` file of a build names each path once. Cloudflare Pages reads only the last block of a path. With a rule for `/**` beside `security`, or a `/*` in your own `public/_headers`, the pages were sent there without the headers of the first block, such as the Content-Security-Policy. Workers and Netlify join such blocks and were not affected, and neither are the servers.

**What to do:** build and deploy again when your site is on Cloudflare Pages. When your own `public/_headers` sets a header that `security` sets too, take it away first (`! X-Frame-Options`): the host joins two values.
