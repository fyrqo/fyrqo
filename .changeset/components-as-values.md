---
"fyrqo": minor
---

Changes (Languages): pages whose components are values run in the program of a Duoryn server, as in `const Icon = icons[name]`, `<props.icon />` or a component inside of another one. So do those that ask whether an element is there, as in `props.icon ?? <Star />`. Grouping rows with a `Map`, as in `const list = groups.get(kind) ?? []; list.push(row); groups.set(kind, list)`, a `case` that goes on with the next one, and `[...Array(3).keys()]` have a form in Duoryn too.
