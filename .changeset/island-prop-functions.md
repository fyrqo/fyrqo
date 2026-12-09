---
'@fyrqo/server': patch
---

In dev, a function nested inside an island prop (`data.pattern.behavior`) is named in a warning: JSON leaves it out, so it was `undefined` in the browser without a word. Functions passed directly as props were already reported.
