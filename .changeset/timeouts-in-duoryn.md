---
"fyrqo": minor
---

Changes (Servers): A route with a `timeout` rule runs in a server in Duoryn when it waits for nothing. Until now each one was answered by the JavaScript. A route that calls another server or a `.duo` function stays there, as only a route that waits can be late.
