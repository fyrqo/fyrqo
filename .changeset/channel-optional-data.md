---
"fyrqo": patch
---

Changes (API): data that a channel's contract allows to be left out may be left out. An event or a call whose schema is `.optional()` gives the handler `undefined`, and one with `.default(…)` the default. Before, the server answered such a message with a 400. Without a contract a handler gets `undefined` for data that was left out, where it got `null`.
