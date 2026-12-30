---
"fyrqo": patch
---

A route with `idempotent` runs in the program of a server in Duoryn. Only a request that names an `Idempotency-Key` goes to the JavaScript, which keeps the answers for a repeat. Before, the whole route stayed JavaScript.
