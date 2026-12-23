---
"fyrqo": patch
---

With `compression()`, a streamed answer gives every piece as it comes. Some pieces of a stream may be empty: an AI model's answer may have them before its first word and at its end. Before, two empty pieces in a row stopped the answer there, and it never ended.
