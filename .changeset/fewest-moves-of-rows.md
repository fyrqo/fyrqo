---
"fyrqo": patch
---

When a list changes its order, `<For>` moves the fewest rows. If the last of 1,000 rows goes to the top, one row moves, where up to 999 did. The focus stays where it is. The rows that stay keep their animations and what their frames have loaded. In browsers with `moveBefore()`, so does the row that moves. Swapping two of 1,000 rows takes a sixth of the time. Client code: 0.2 KB more (Brotli) in an island with a `<For>`.

Changes (Pages): the options of a `<select>` without a `value` go in from the first to the last, so the first one is chosen, as in a page from the server. Before, a list of options that was drawn in the browser started with its last one.

**What to do:** nothing, unless your page counts on the last option. Pass its `value` then.
