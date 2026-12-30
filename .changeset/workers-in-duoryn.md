---
"fyrqo": minor
---

Changes (Languages): a server in Duoryn runs one process for each processor, and at least 8, in place of 8 for each. On a machine with 16 threads it gives more than twice as many small answers, the slowest 1% take a fifth of the time, and it needs less memory. `duoryn.workers` still sets another number.
