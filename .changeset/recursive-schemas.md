---
"fyrqo": patch
---

Checking a value takes time in proportion to its size, also with a recursive schema, on both runtimes. A branch of `anyOf`, `oneOf` or `not` stops at its first issue, and each `$ref` looks at a value once.

- A value may hold 64 lists and objects inside each other. The limit counted steps through the schema before, so a recursive union ended after about 16 levels.
- A value that goes on deeper is refused with `Schema depth exceeded`, also where `not` or `oneOf` looks at it.
