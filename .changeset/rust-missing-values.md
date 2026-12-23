---
"fyrqo": minor
---

The Rust build reads a value that is not there as JavaScript does. A member of `null` or `undefined` (`user.name`, `user.tags.map(…)`, `const { name } = user`) throws a `TypeError`, and so does a method the value does not have. Such a read gave `undefined` before. The request ends with a 500, or your `catch` gets the error, the same on both runtimes. Write `user?.name` where a value may be missing.
