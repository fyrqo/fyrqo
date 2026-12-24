---
"fyrqo": patch
---

Changes (API): `fyrqo api diff`, `fyrqo api verify` and the changelog of the API reference page also compare webhooks, callbacks, the type of an answer's header, and how a parameter is written (`style`, `explode`, `content`). They said nothing about those. A field that is gone from a webhook counts as breaking, since the client receives it.
