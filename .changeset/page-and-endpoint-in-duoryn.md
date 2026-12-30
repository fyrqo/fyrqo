---
"fyrqo": patch
---

A page and an endpoint at one address (`+page.tsx` beside `+server.ts`) run in the program of a server in Duoryn, where both stayed JavaScript before. The method and `Accept` decide who answers, as on the other runtimes. When one of the two has no Duoryn form, only that one stays.

Fixes for a server in Duoryn: a redirect that an endpoint throws no longer gets the `cache` of its route, and a query without a required `search` value is refused also by a route whose code never reads `search`.
