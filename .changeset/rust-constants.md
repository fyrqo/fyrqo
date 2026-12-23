---
"fyrqo": patch
---

The Rust build makes a constant of a module once, as JavaScript does, and not again wherever it is read. `const STARTED = Date.now()` is the same time on every request. An object in a constant is one object, so `PRODUCTS.indexOf(PRODUCTS.find(…))` finds it, and a lookup in a long table no longer copies the table. The constants are made in order when the first request uses the module, those of imported modules before. A constant that can't be made throws its error for everyone who uses the module. The plain values in the setup of a store are made with the store.
