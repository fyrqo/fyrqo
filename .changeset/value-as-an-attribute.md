---
"fyrqo": patch
---

`<progress value={done.value}>` and `<meter>` without a number no longer stop the island. A bar without a `value` shows that something is going on, as in the HTML from the server.

Changes (Pages): in an island, the `value` of `<progress>`, `<meter>`, `<li>`, `<button>`, `<option>` and `<data>` is written as an attribute, as the server does it. Before, it was set as a property: `<li value={undefined}>` counted from `0`, and a `<progress>` threw at `undefined`.

**What to do:** nothing, unless a test or a style sheet looks at that attribute.
