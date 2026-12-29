---
"fyrqo": patch
---

Changes (Pages): a page whose `head` is a function is rendered faster on the JavaScript servers. For each `head`, also that of a layout, the server made a copy of the context, and for that it parsed the address, read the cookies and made an ID for the request, although nobody had asked for them. A small page with a title from its data now gives 15% more requests per second on Bun, 9% on Node and 5% on Deno.
