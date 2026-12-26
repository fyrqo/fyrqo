---
"fyrqo": patch
---

A TypeScript server under full load leaves a tenth of the processors free, as `server.reserve` says. With quick requests it used all of them until now: they finish one after the other, so there was never a second one to hold back. The server now rests for a moment every few milliseconds while it is above its share. Its processes add up what they use, so one with more to do than the others may take what they leave.

Measured with four workers on four processors: they use 90% to 91% in place of 96% to 97%. With 256 connections asking for a small JSON answer, half of the health checks are answered within 5 ms in place of 9 ms on Bun, 12 ms in place of 48 ms on Node, and 8 ms in place of 23 ms on Deno.

Changes (Servers): a TypeScript server at its limit (`server.reserve`) answers fewer requests a second. On Bun, a small JSON answer comes 10% less often with 64 connections, 11% with 256 and 15% with 2,000, and a `POST` with a checked body 10%, 6% and 7%. On Node it is 6% to 7% with 64 connections and on Deno 8% to 10%, and with 256 connections no difference that stands out from one run to the next. Below the limit nothing changes.

**What to do:** nothing in most apps. `server.reserve: 0` turns it off, and the server uses all of the processors again.
