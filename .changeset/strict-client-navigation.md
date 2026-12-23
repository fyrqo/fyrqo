---
"fyrqo": patch
---

Client navigation works under the strict preset of `securityHeaders()`, which every new app has. Pages with islands, streamed content, stores, JSON-LD or a script of their own open in place, by a link and after a form. Before, Trusted Types stopped the router halfway: a link ended in a full page load, and after a form the page before stayed on screen under the new address, or the new one came without working buttons. A language switch in an app without client navigation stopped the same way, with a page in two languages.

A page that cannot be put in whole is loaded by the browser. After a form that is the page the form led to, so nothing is sent twice.

Changes (Pages): with client navigation and a policy that has `'strict-dynamic'`, a page with a script without the page's nonce opens by a normal page load, and the browser decides on that script. So does a page with a script of its own that has a nonce when the page on screen has none, as a prerendered page: before, the browser refused that script. A script with a nonce in a streamed part of a page runs now, too.

**What to do:** give your own scripts the nonce (`cspNonce: true`, then `nonce={ctx.nonce}`) if such pages should open in place.
