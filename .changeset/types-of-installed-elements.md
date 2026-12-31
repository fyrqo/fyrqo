---
'fyrqo': minor
---

Changes (Pages): the elements of every package in your `package.json` that declares a `customElements` manifest are typed in JSX, also
when a page imports them itself and `elements` does not name them: `<pm-badge tone="succes">` is a type error with the
right word beside it. An attribute also takes a function or a signal, a number as text and a list as JSON. A manifest
that cannot be read types nothing and stops no build.

**What to do:** run `fyrqo sync`. A value that TypeScript knows as `string` only, where an element lists its values,
needs those values as its type (`as const`, or the type the package exports).
