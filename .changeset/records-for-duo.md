---
"fyrqo": minor
---

Changes (Languages): in a server in Duoryn, endpoints and pages call `.duo` functions that take or give records, enums, `Option` and nothing at all in the program itself. Before, only functions with numbers, texts, flags and lists of them ran there, and any other kept its route in JavaScript. A page's `loader` may also hand on the promise of another function: `loader = async () => bill(id)`. An `Int` that is too large for a number of JavaScript is an error there as on the other runtimes, and was rounded.
