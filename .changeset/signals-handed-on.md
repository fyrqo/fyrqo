---
'fyrqo': patch
---

Changes (Rust): a signal that a component hands on is a signal there too. `<Half count={count} />` with `count.value` inside, `const ui = { count: signal(1) }` with `ui.count.value`, and a signal in a list or as an argument were read as nothing on the Rust server, so the page came without their values until the browser took over.
