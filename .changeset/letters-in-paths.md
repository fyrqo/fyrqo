---
"fyrqo": patch
---

A path in the config may have any letters.

Changes (Requests): `headers`, `rules`, `rateLimit`, `backend.routes` and the paths of `i18n` match a page such as `/über-uns` when they are written with its own letters. Before, only the encoded form matched (`/%C3%BCber-uns`), and a rule with other letters had no effect.

**What to do:** look at the rules you have for such paths. They count now.
