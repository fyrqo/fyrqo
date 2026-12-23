---
"fyrqo": patch
---

Changes (Data): SQLite on a Node before 22.13 fails with a message that names the version it needs. Such a Node has SQLite behind a flag or not at all, and the message was `No such built-in module: node:sqlite`.
