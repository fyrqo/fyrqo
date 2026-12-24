---
"fyrqo": patch
---

Changes (Pages): in an island, a spread that reads reactive state follows it, on elements and on components. `<input {...field.value} />` gets the attributes, the handlers and the names that the signal has now, and `<button {...(busy.value && { disabled: true })} />` loses `disabled` again. Before, the element kept what the spread gave when it was made. Client code: 0.5 KB more (Brotli) in an island with such a spread, 0.2 KB in one with another spread.

**What to do:** nothing in most apps. Where a spread must keep its first values, read them once before the JSX: `const first = field.value`, then `{...first}`.

A spread of `false`, as in `{...(busy && props)}`, contributes nothing, also beside other attributes. Before, it threw there.
