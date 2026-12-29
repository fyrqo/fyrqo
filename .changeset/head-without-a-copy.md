---
"fyrqo": patch
---

Changes (Pages): a page whose `head` is a function is rendered faster on the JavaScript servers. For each `head`, also that of a layout, the server made a copy of the context, and for that it parsed the address, read the cookies and made an ID for the request, although nobody had asked for them. A small page with a title from its data now gives 15% more requests per second on Bun, 9% on Node and 5% on Deno.

Changes (Pages): a page whose title comes from a function no longer says `private, no-cache` to visitors with a cookie when nothing of it reads one. Its `cache-control` is `no-cache`, as on a page without such a function. It is still private when the function, a loader or the page reads a cookie or the session.
