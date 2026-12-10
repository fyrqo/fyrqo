---
'@fyrqo/config': patch
'fyrqo': patch
---

The default `Permissions-Policy` no longer names `browsing-topics`: browsers removed the Topics API, and Chrome logged a warning for the unknown feature in every page and frame.
