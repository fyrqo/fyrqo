---
"fyrqo": minor
---

A server in Duoryn passes WebSockets on, so channels use them there too. The app behind it checks the origin,
runs the hooks and keeps the limits, as it does without the program.

Changes (Servers): with `--runtime duoryn`, a channel opens over a WebSocket. It got a 426 and went over SSE. WebSockets and
event streams together can hold 1,792 connections of one server; the next ones get a 503 with `Retry-After`.

Changes (Servers): with `--runtime duoryn` and the app's JavaScript behind the program, a stop ends event streams of
channels at once. With one open, it waited until the time for the stop was nearly over.
