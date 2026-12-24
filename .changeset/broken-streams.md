---
"fyrqo": patch
---

`handleError` hears of an endpoint's own stream that breaks half-way.

Changes (Servers): when the stream that an endpoint answers with fails after its first part (a CSV export whose database goes away), the error is in the log with the request's id, and `handleError` gets it once, with `where: 'stream'` and the status that has gone out. The visitor has half of a file, as before: the connection is closed. Node and the Rust server wrote nothing at all, Bun and Deno printed the error without its request, and no server told `handleError`. A visitor who leaves early is no failure and is not reported.

Changes (Rust): over HTTP/3, an answer whose stream fails is cut, as over HTTP/1.1 and HTTP/2. It ended like a whole one, so a browser kept half of a file and said nothing.
