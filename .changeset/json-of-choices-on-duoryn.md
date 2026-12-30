---
"fyrqo": patch
---

Changes (Languages): on Duoryn, the two sides of a choice need no type in common where only their JSON is shown: `json(found ? [found] : [])`, `json(ok ? { user } : { error, details })`. Such an endpoint was answered by JavaScript before. A class of errors may have optional fields (`readonly row?: Row`).

On Duoryn, a list of texts and numbers has the methods of every other list: `[row.id, row.name, row.price ?? ''].join(',')` for a line of a CSV file.
