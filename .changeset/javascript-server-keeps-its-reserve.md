---
"fyrqo": patch
---

A TypeScript server under full load leaves a tenth of the processors free, as `server.reserve` says. With quick requests it used all of them until now: they finish one after the other, so there was never a second one to hold back. The server now rests for a moment every few milliseconds while it is above its share. Its processes add up what they use, so one with more to do than the others may take what they leave.

Measured with four processes on four processors: they use 90% to 91% in place of 96% to 97%. With 256 connections asking for a small JSON answer, half of the health checks are answered within 5 ms in place of 9 ms on Bun, 12 ms in place of 48 ms on Node, and 8 ms in place of 23 ms on Deno. Another program that needs a third of a processor finishes its work about a fifth to a quarter sooner. One that never rests itself gains nothing, and one that needs very little gains hardly anything.

This has a price at full load: on Bun 6% to 11% fewer requests a second, and up to 15% with 2,000 connections; on Node and Deno up to 10% with 64 connections, and next to nothing with 256. Below the target nothing changes. `server.reserve: 0` turns it off.
