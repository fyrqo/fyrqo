---
"fyrqo": patch
---

Changes (API): `fyrqo api diff`, `fyrqo api verify` and the changelog of the API reference page also compare webhooks, callbacks, the type of an answer's header, and how a parameter is written (`style`, `explode`, `content`). They said nothing about those. A field that is gone from a webhook counts as breaking, since the client receives it.

Changes (API): the changelog of the API reference page also names a header that only the newer version's answer has, such as `response 200 header Cache-Control`. It named only one that was gone.

Changes (API): so the count above that changelog, `… breaking, … compatible`, can be higher than before for the same two versions.
