---
"fyrqo": minor
---

Changes (Languages): `logs()` and `requestId()` no longer send all routes of an app with a Duoryn server to the JavaScript. The program writes the line of each request that it answers, with the same fields, and gives the answer, `ctx.requestId` and the log one id.

A slow reader of the log no longer lets the memory of a server in Duoryn grow without end, and its last lines arrive when it stops.

In a server in Duoryn the text of an error stays one line of the log: a line break in it is written as `\n`.
