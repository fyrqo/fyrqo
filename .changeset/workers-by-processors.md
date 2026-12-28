---
'fyrqo': minor
---

A server in Duoryn starts as many workers as the machine that it runs on can use. Under full load it answers more requests, and the slowest ones take a quarter as long.

Changes (Servers): with `--runtime duoryn` and without `duoryn.workers`, the server computes 8 requests at once for each processor, and at least 8. It was 256 on every machine. When long calculations hold all of these places, other processes stand in for them. So as many calculations that never end as there are workers no longer stop the server: with twice as many, other requests wait about half a second once, and with eight times as many up to 13 seconds.

**What to do:** nothing in most apps. Set a higher `duoryn.workers` when many requests of your app compute for long and short ones have to be fast beside them.
