---
"fyrqo": patch
---

Changes (Servers): with `compression()`, the JSON of an error is no longer compressed when it is smaller than `minBytes`, on Bun, Node and Deno. It was sent as a stream of a few bytes that took more room than the text itself.
