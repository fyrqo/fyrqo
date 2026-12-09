---
'@fyrqo/adapter-utils': patch
'@fyrqo/adapter-static': patch
'@fyrqo/adapter-cloudflare': patch
---

`noTransform` marks only pages: Cloudflare does not compress a `no-transform` response, and build files (`/_fyrqo/*`) never get the analytics beacon, so they lost compression for nothing. The docs now say pages are sent uncompressed too, and recommend turning the beacon off in Cloudflare's dashboard instead.
