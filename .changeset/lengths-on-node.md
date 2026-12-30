---
"fyrqo": patch
---

Changes (Servers): on Node, an answer whose text is known before it is sent names its `content-length`, also when the app or the framework changed its headers on the way. It was sent in pieces, `transfer-encoding: chunked`, as an answer of unknown length is.
