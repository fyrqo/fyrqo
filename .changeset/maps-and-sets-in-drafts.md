---
"fyrqo": patch
---

`draft` takes the maps and sets that a recipe makes of the draft or moves in it: `d.people = new Map([...d.people].filter(…))`, `d.picked.add(d.list[0])`, `Map.groupBy(d.list, …)`, a reordered list of maps. So does a new value that it returns, such as `draft((d) => d.filter(…))`. Before, the update worked, and the next read of the value threw `Proxy has already been revoked`. Adding a row to a list of 10,000 takes about 40% less time. Changing one entry of a map or a set of that size takes about 1 ms longer.
