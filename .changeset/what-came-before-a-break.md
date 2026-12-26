---
'fyrqo': patch
---

The Rust server sends what an answer had before its stream broke. When both came at the same moment, the visitor got an empty connection, without the status and the part that was ready. The visitor still sees that the answer is not whole, and `handleError` is told as before.
