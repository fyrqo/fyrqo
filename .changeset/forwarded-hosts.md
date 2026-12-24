---
"fyrqo": patch
---

Behind a proxy, the site's host name comes from `Host`, and the guide says what each proxy needs.

Changes (Servers): with `server.trustProxy`, both servers take the site's host from `Host`, the header that a proxy has to set anyway. `X-Forwarded-Host` came first until now, and counts with `server.forwardedHost: true` alone.

**What to do:** if your proxy changes `Host` and writes `X-Forwarded-Host` itself, set the new `server.forwardedHost: true`. Apache without `ProxyPreserveHost` and Azure Front Door do. The log says once when the two headers differ.

Changes (Build): `fyrqo build` warns of `server.trustProxy: true` in an app with rate limits. With the number of your proxies in its place, a limit counts by the address that your own proxy saw.

**What to do:** set the number of proxies instead. The [guide](/docs/deployment#forwarded-request-headers) has it for nginx, AWS, Cloudflare and Google Cloud.
