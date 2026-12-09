---
'@fyrqo/compiler': patch
---

A `<select value={x}>` whose options are a dynamic list now shows `x` chosen: its props are set once the options are in, where the value used to be set first and lost.
