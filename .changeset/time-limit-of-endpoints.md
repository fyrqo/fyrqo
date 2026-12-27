---
'fyrqo': patch
---

On a server in Duoryn, `server.limits.requestTimeout` counts only for the endpoints that Duoryn answers. It also ended answers of your JavaScript that took longer as a whole, such as a stream of events or a large download from a route. Short endpoints are faster: an address without parameters is found at once, and an endpoint that repeats nothing needs no timer.
