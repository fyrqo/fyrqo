---
'fyrqo': patch
---

Changes (API): the typed client takes the `params` of a path also when the `route()` of its endpoint has no schema for them. Until now TypeScript refused them there, and the call failed with `Missing param "id" for /api/users/[id]`. The `params` of a path like `/api/greet/[[lang]]`, where all of them are optional, can be left out.

**What to do:** where TypeScript now asks for `params`, give the call the ones of its path.
