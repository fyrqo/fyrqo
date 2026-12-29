---
"fyrqo": minor
---

Changes (Languages): a callback that compiles to Duoryn may have a `return` in a `switch` and in an `if` without `else`, as in `items.map((item) => { if (!item.open) return null; … })`. Before, such a callback kept its route in the JavaScript.
