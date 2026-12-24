---
"fyrqo": patch
---

Changes (API): a visitor who leaves an event stream (`stream()`) is no error any more. Each one who left while the stream waited for its next event was reported: a line in the log and a call of `handleError`.
