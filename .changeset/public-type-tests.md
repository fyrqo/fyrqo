---
'fyrqo': patch
---

Two public types are stricter, found by the new type tests of every export (RFC 0020). `provide(ctx, value, fn)`
checks `value` against the context's type instead of widening the type to fit it: `provide(theme, 'blue', fn)` on a
`'light' | 'dark'` context is now a type error. `render()` of `fyrqo/test` takes what a component renders
(`JSX.Element`, or a function that returns one) instead of `unknown`.
