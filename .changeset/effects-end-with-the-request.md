---
"fyrqo": patch
---

An `effect` in a store ends with the request whose loader, action or endpoint used the store. When it read a store that all requests share (`scope: 'app'`), that one kept it: the server's memory grew with each request, and every write ran the effects of all requests before. An endpoint that answers with something else than JSON (a text, a file, a stream) still keeps it: end it there with the store's `$dispose()`.
