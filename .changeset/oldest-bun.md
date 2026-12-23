---
'fyrqo': minor
'create-fyrqo': minor
---

Fyrqo needs Bun 1.4.5 or newer, and its tests run on that version too, not only on the newest one. Older ones never
worked completely: with Bun 1.4.0 `fyrqo dev` answered with build errors after an edit.

Changes (Build): with a Bun older than 1.4.5, every command starts with a line that says so.

**What to do:** `bun upgrade`.
