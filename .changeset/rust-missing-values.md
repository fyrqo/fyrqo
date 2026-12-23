---
"fyrqo": minor
---

Changes (Rust): on the Rust runtime, a member of `null` or `undefined` (`user.name`, `user.tags.map(…)`, `const { name } = user`) throws a `TypeError`, as in JavaScript, and so does a method the value does not have. The request ends with a 500, or your `catch` gets the error. Such a read gave `undefined` before.

**What to do:** write `user?.name` where a value may be missing. The TypeScript runtime, and so `fyrqo dev`, throws in the same places.
