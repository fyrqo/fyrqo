---
'fyrqo': patch
---

The typed client takes the `params` of a path also when the `route()` of its endpoint has no schema for them. Until now TypeScript refused them there, and let a call through that asked for the address `/api/users/[id]` as it is written.
