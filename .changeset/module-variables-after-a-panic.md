---
"fyrqo": patch
---

On the Rust server, a variable at the top level of a module (`let closed = true`) keeps its value when a change of it panics. It read as `undefined` from then on, and no later change counted.
