---
"fyrqo": patch
---

Behind a proxy, a visitor can no longer choose the site's host name, and the guide says what each proxy needs.

Changes (Servers): with `server.trustProxy`, both servers take the site's host from `Host`. They took it from `X-Forwarded-Host` when a request had one, and most proxies pass that header on as a visitor sent it.

**What to do:** if your proxy changes `Host` and writes `X-Forwarded-Host` itself, set the new `server.forwardedHost: true`. Apache without `ProxyPreserveHost` and Azure Front Door do. The log says once when the two headers differ.

Changes (Build): `fyrqo build` warns of `server.trustProxy: true` in an app with rate limits. It counts by the first address in `X-Forwarded-For`, and a visitor can write that one, unless the proxy replaces the header.

**What to do:** set the number of proxies instead. The [guide](/docs/deployment#forwarded-request-headers) has it for nginx, AWS, Cloudflare and Google Cloud.
