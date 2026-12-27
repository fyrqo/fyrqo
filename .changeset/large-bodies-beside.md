---
'fyrqo': patch
---

The Rust server reads a JSON body straight into the values the app gets: 40% less time for one of 16 KiB. A body over 64 KiB no longer holds up the other requests of its thread while it is read, which takes 20 ms for a megabyte.

`ctx.kv` in memory, which also counts the rate limits, keeps its values in 64 parts. Clearing out what has expired stopped every request that used it, for 30 ms with 100,000 keys; now it stops those of one part, for less than a millisecond.
