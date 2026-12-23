---
"fyrqo": patch
---

Changes (Servers): on Node, an answer that goes out before the request's body was read no longer blocks the connection. The server reads the rest of the body, drops it, and answers the next request. Before, a refused upload (a 401 or a 404) left the next request on that connection without an answer, and a proxy in front showed a 502. When more than 10 MiB are left, the connection ends after the answer.

What changes in an app on Node:

- **Work after the answer** (`ctx.defer`, a `background` hook) that begins to read the body gets an error that says so. On Bun and Workers it was so already.
- **`request.body.cancel()`** no longer closes the connection.
- **An upload that the client breaks off** fails with the reason of `request.signal`.

**What to do:** look at work that runs after the answer (`ctx.defer`, a `background` hook) and reads the request's body. It can finish reading a body it has begun to read, but it can no longer begin to. Read the body before you answer, and give that work what it needs.
