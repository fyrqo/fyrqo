---
"fyrqo": minor
---

Changes (Languages): in Duoryn, code may change what is inside of an object that it made or received, as in `order.address.city = city`, `grid[y][x] += 1`, `for (const line of order.lines) line.total = line.price * line.count`, `const row = rows[i]; row.count += 1` and `const group = groups.get(kind)`. Such routes no longer wait for the JavaScript.
