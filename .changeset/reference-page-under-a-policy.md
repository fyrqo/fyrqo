---
"fyrqo": patch
---

Changes (API): the API reference page works under the Content Security Policy of `securityHeaders()`, the strict preset included. The policy did not name the page's own scripts, so the browser refused them in production: search, filters, "Try it" and the theme button did nothing, and `report` told of two unknown scripts. The policy at the page's address now has their hashes, and so has the script inventory (`security/scripts.json`). The policy of every other page is as before.
