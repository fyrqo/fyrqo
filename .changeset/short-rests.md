---
'fyrqo': patch
---

A server on Node or Deno under full load answers its slowest requests two to three times sooner. To keep the reserve (`server.reserve`) it rested for five milliseconds at a time. Now its thread sleeps for half a millisecond, more often, as the server on Bun did for one. The slowest 1% of the answers with small JSON: 6.7 → 3.5 ms on Node and 7.1 → 2 ms on Deno, with as many requests per second as before.
