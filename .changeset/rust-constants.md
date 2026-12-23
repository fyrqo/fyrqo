---
"fyrqo": patch
---

Changes (Rust): on the Rust runtime, a constant of a module is made once, as on the TypeScript runtime, and not again wherever it is read. `const STARTED = Date.now()` is the same time on every request. An object in a constant is one object, so `PRODUCTS.indexOf(PRODUCTS.find(…))` finds it. A module's constants are made in order when a request first uses the module, after those of the modules it imports. One that can't be made throws its error for everyone who uses the module.

**What to do:** move a value that has to be new each time, such as `const today = new Date().toISOString()`, into the function that uses it.

A lookup in a long table no longer copies the table. The plain values in the setup of a store are made with the store.
