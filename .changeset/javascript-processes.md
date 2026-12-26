---
"fyrqo": minor
---

`backend: { processes: 2 }` runs the JavaScript beside a Rust server in more than one Bun process. A call goes to the one with the fewest at work, and one that ends takes only its own calls with it. Each has the modules of the app, and what they keep, for itself.
