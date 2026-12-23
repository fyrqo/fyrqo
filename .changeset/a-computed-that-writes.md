---
"fyrqo": patch
---

A `computed` that sets a signal no longer leaves a reader behind. An effect or a part of a page that reads two computeds, of which the second sets a signal that the first depends on, kept the first one's old value, also after later changes. The client code grows by 18 bytes.
