---
"fyrqo": patch
---

Changes (Rust): a prop whose name starts with `on` but holds data, such as `onSale={untrack(() => props.sale)}`, reaches its component on the Rust server when its value comes from a call that takes a function. It was missing there, and only there. Where portable code can't make the value (`onSale={pick(rows, isNew)}` passes a function on), the build says so as for every other prop: it stops, or names the island whose HTML only the browser makes.

**What to do:** when the build names such a line, compute the value with an array method in the page, `rows.find((row) => row.new)`. Event handlers are left out of the server's HTML as before.
