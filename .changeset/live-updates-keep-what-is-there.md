---
"fyrqo": patch
---

Changes (Build): live updates of `fyrqo dev` keep more of what is there. An island that starts while the page is still being sent keeps its state, and one click on it counts once: before, it started a second time after an edit. A signal keeps its value itself, also the class instances in a list: before, it got a copy without their methods.

Changes (Build): in `fyrqo dev`, an edit to a store, or to a file that the store imports, reloads the pages that use one. Before, they went on with the old store, without its new fields.

Changes (Build): a page of `fyrqo dev` whose live connection is refused, by a proxy for example, stays open and says so once in the console. Before, it reloaded again and again.
