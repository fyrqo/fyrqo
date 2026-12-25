---
"fyrqo": patch
---

Changes (Requests): `fetchPublic` refuses port 0, as in `http://example.com:0/`, with `TypeError: fetch failed`, and looks up no name for it. The TypeScript servers asked port 80 or 443 in its place.
