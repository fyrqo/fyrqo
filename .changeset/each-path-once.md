---
"fyrqo": patch
---

Changes (Hosts): each path is in the `_headers` of a build once, with all that the build's rules and your own file say of it.

Cloudflare Pages reads only the last block of a path. With a rule for `/**` beside `security`, or a `/*` in your own `public/_headers`, the pages were sent there without the headers of the first block, such as the Content-Security-Policy. The servers were not affected.

**What to do:** build and deploy again when your site is on Cloudflare Pages. When your own `public/_headers` sets a header that `security` sets too, take it away first (`! X-Frame-Options`): the host joins two values.

Changes (Hosts): on Cloudflare Workers, the `cache-control` of the files in `/_fyrqo/` has its value once. With rules for `cache` in the app it was there twice.

Changes (Hosts): in the file `/_headers`, a path `/…` that had two blocks has one.

Changes (Hosts): in the file `/_headers`, the lines for `Cache-Control` stand in the one block of their path.
