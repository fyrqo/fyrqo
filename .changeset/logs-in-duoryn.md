---
"fyrqo": minor
---

Changes (Languages): `logs()` and `requestId()` no longer send all routes of an app with a Duoryn server to the JavaScript. The program writes the line of each request that it answers, with the same fields, and gives the answer, `ctx.requestId` and the log one id.

`metrics()` neither: the program counts what it answers, and a scrape of the server has the counts of both. With `telemetry()` it also makes the span of each answer, with the same attributes and the caller's `traceparent`, and the server that starts it sends them. `profile.slow` writes its line there as well.

On the Rust server a span has the user agent also when that has letters outside of ASCII, and the path of a log line ends without a `?` that has nothing behind it, as in TypeScript.

A slow reader of the log no longer lets the memory of a server in Duoryn grow without end, and its last lines arrive when it stops.

In a server in Duoryn the text of an error stays one line of the log: a line break in it is written as `\n`.
