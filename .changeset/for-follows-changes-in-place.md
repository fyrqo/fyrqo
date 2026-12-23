---
"fyrqo": patch
---

Draw `For` again when the `reactive` list it shows is changed in place: `push`, `splice`, `sort`, `list[0] = item`, `list.length = 0` and every other way, with and without `key`. Rows that stay keep their elements.
