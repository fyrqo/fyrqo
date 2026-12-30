---
"fyrqo": patch
---

Changes (Servers): where an app compresses its answers, the JSON of an error under 512 bytes is sent as it is on Bun, Node and Deno, as every other small answer. It had a `content-encoding`, and took more room than the text itself.
