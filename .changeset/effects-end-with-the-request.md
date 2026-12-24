---
"fyrqo": patch
---

An `effect` or a `resource` in a store ends with the request whose loader, action or endpoint used the store. When it read a store that all requests share (`scope: 'app'`), that one kept it: the server's memory grew with each request, and every write ran the effects of all requests before.
