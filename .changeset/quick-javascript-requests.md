---
'fyrqo': minor
---

The JavaScript server needs much less processor time for a request, so it answers more of them. What a route has (hooks, guards, limits, header rules, a schema) is found out once, and a request runs only that. A step that has nothing to wait for goes on at once, and `ctx.url`, `ctx.ip`, cookies and the request id are made when something reads them. On Bun, a small JSON endpoint answers about a fifth to a quarter more requests per second, a 404 about a quarter more. The order of hooks, the checks, the headers and the texts of errors are as they were.

`server.reserve` costs less too: a busy server rests less often and a little longer, for some five milliseconds in fifty. Large JSON answers gain most, by about a third.

Two things no longer hold up the other visitors: an answer of more than 16 KB is compressed beside the thread that serves, and on Bun, on Linux, log lines wait for a slow reader of the pipe in memory, up to 16 MB, as they do on Node.
