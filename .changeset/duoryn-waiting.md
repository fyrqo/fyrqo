---
"fyrqo": minor
---

`duoryn.waiting` says how many requests may wait at once in a server in Duoryn for the JavaScript or the Rust server behind
it. It was fixed at 2,048. Without the option it follows the machine or the container: as many as fit into a quarter of the
memory, about 1,990 requests for each GB, and into half of the processes that the system allows, at least 256.
