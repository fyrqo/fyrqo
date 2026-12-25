---
"fyrqo": patch
---

Changes (Requests): `fetchPublic` and `fyrqo::fetch::fetch_public` refuse `168.63.129.16` too, the address at which Azure's machines reach Azure's own services. It is no private address by its number.

**What to do:** nothing. A server on Azure that has to call that address itself uses `fetch`.
