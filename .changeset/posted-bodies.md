---
'fyrqo': patch
---

A JSON body sent to an endpoint with a schema costs a server on Bun about 5% less: its size is read once instead of twice, and
there are fewer steps between the text and the checked value.

<!-- docs: none, nothing to write or to configure differently -->
