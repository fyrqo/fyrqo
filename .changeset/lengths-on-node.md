---
"fyrqo": patch
---

Changes (Servers): on Node, an answer whose text is known before it is sent names its `content-length`, also when the app or the framework changed its headers on the way.

Changes (Servers): on Node, such an answer goes out in one piece. It was sent in pieces, `transfer-encoding`: `chunked`, as an answer of unknown length is.
