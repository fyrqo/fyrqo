---
"fyrqo": patch
---

`<progress value={done.value}>` and `<meter>` no longer stop the island at a value that is no number, such as `NaN`.

Changes (Pages): in an island, the `value` of `<progress>`, `<meter>`, `<li>`, `<button>`, `<option>` and `<data>` is written as an attribute, as the server does it. Before, it was set as a property, which made `0` or an empty text of `undefined` and `null`. Without a `value`, a `<progress>` shows now that something is going on, a `<li>` goes on counting, and an `<option>` stands for its text.

**What to do:** pass the value that you mean: `<progress value={done.value ?? 0}>` for an empty bar, `<option value="">All</option>` for an option that stands for nothing.
