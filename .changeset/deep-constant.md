---
"fyrqo": patch
---

The Rust server compares a value with a `const` or `enum` value of a schema as deep as the JavaScript server does. They differed for an empty list or object with exactly 64 levels around it.
