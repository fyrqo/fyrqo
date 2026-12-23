---
"fyrqo": patch
---

Changes (Apps): live updates of `fyrqo dev` are right in more cases:

- An island that starts while the page is still being sent keeps its state, and one click on it counts once. Before, it started a second time after an edit.
- A signal keeps its value itself. Before, it got a copy, in which the class instances of a list had lost their methods.
- An edit to a store, or to a file that the store imports, reloads the pages that use one. Before, they went on with the old store, without its new fields.
- A page whose live connection is refused, by a proxy for example, stays open and says so once in the console. Before, it reloaded again and again.
