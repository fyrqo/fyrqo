---
"fyrqo": minor
---

Changes (Servers): on `--runtime duoryn`, no process of the program waits any more for a route that stays JavaScript. A worker hands the request over and is free for the next one, and the answer goes to the visitor from two processes that read all of them, also a stream or a large file, no faster than the visitor takes it. On a full machine it also waits for its turn there. On a server with four processors that is 47,000 small answers of JavaScript a second instead of 31,000, and 1,000 open streams need no process each. Uploads over 64 KB, WebSockets and requests with an unusual `Host` go over HTTP as before. Such a server needs Duoryn 0.19.0 or newer, and the build says so with an older one.

**What to do:** get the portable edition of 0.19.0 and name it in `duoryn.compiler`, also in your CI.
