---
'@fyrqo/adapter-utils': patch
'@fyrqo/adapter-static': patch
'@fyrqo/adapter-cloudflare': patch
---

`noTransform` option for `staticAdapter` and `cloudflareAdapter` (off by default): `no-transform` is added to `Cache-Control` in the `_headers` file (pages still revalidate on every visit; hashed build files stay immutable), and on the pages the Cloudflare worker renders, so Cloudflare serves them as built and injects nothing (its Web Analytics beacon, for one).
