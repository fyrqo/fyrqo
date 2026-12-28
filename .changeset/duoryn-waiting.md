---
"fyrqo": minor
---

`duoryn.waiting` says how many requests may wait at once in a server in Duoryn for the JavaScript or the Rust server behind
it. It was fixed at 2,048. Without the option it follows the memory that the server may use: a quarter of it, about 1,990
requests for each GB, at least 256 and at most 6,371.
