---
"fyrqo": patch
---

`event.detail` of an element's event has the type that the package's `custom-elements.json` names, also one of the package's own: with `type.references` in the manifest, `on:pm-move` of a board gives a `KanbanMove` without a cast. Types inside types, lists of values and unions are read whole; before, a detail with an object in it was cut at its first comma. A name that the manifest does not place stays `any` inside an object, and `unknown` by itself.
