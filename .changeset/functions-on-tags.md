---
'fyrqo': patch
---

Changes (Rust): an island with functions on its tags, as in `<p title={() => name.value}>{() => name.value}</p>`, is drawn by the server. Before, the Rust server sent its place empty, and the browser drew it.

A Duoryn server draws such an island too. Before, its page stayed JavaScript.
