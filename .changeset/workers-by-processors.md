---
'fyrqo': minor
---

A server in Duoryn starts as many workers as the machine that it runs on can use. Under full load it answers more requests, and the slowest ones take half as long.

Changes (Servers): with `--runtime duoryn` and without `duoryn.workers`, the server computes 16 requests at once for each processor, at least 32 and at most 256. It was 256 on every machine. As many calculations that never end stop the server until `server.limits.requestTimeout`, so on 4 processors that is 64 of them at the same moment.

**What to do:** nothing in most apps. Set `duoryn.workers: 256` for the number from before, when many requests of your app compute for long.
