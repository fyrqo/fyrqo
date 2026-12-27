---
'fyrqo': minor
---

The JavaScript server needs much less processor time for a request, so it answers more of them. What a route has (hooks, guards, limits, header rules, a schema) is found out once, and a request runs only that. A step that has nothing to wait for goes on at once, and `ctx.url`, cookies and the request id are made when something reads them. On Bun, a small JSON endpoint answers about two fifths more requests per second, and one that checks its body about an eighth more. A page or a file gains little: drawing it and sending it are most of the work. The order of hooks, the checks, the headers and the texts of errors are as they were.

`server.reserve` costs less too: a busy server rests less often and a little longer, for some five milliseconds in fifty. With large answers it cost up to a third of the requests, and now about a sixth.

Two things no longer hold up the other visitors: an answer of more than 16 KB is compressed beside the thread that serves, and on Bun, on Linux, log lines wait for a slow reader of the pipe in memory, up to 16 MB, as they do on Node.
