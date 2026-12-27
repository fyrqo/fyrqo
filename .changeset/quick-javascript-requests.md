---
'fyrqo': minor
---

The JavaScript server needs much less processor time for a request, so it answers more of them. What a route has (hooks, guards, limits, header rules, a schema) is found out once, and a request runs only that. A step that has nothing to wait for goes on at once, and `ctx.url`, `ctx.platform`, cookies and the request id are made when something reads them. On Bun, a small JSON endpoint answers about twice as many requests per second, one that returns a `Response` of its own about half as many again, and one that checks its body about a quarter more. A file gains little: sending it is most of the work. The order of hooks, the checks, the headers and the texts of errors are as they were.

`server.reserve` costs less too. On Bun the thread sleeps for a millisecond or two at a time, and nobody waits in the queue for the end of a rest: under full load the slowest of a hundred small requests takes about half as long as before. On Node and Deno a busy server rests less often and a little longer, for some five milliseconds in fifty.

Two things no longer hold up the other visitors: an answer of more than 16 KB is compressed beside the thread that serves, and on Bun, on Linux, log lines wait for a slow reader of the pipe in memory, up to 16 MB, as they do on Node.

Changes (Servers): on Bun, a GET or HEAD whose visitor has reset the connection before the server looks at it runs, when nothing needs the visitor's address: no log, trusted proxy, rate limit, audit event or code of the app reads it, and the answer is ready at once. Nobody gets that answer. Every other request of such a visitor is a `499` and runs nothing, as before.

**What to do:** nothing in most apps. Code that a GET handler leaves running without `ctx.defer` or `waitUntil` reads `ctx.platform.clientAddress` before the handler returns: Bun does not know the address after the answer.
