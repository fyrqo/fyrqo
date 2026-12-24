---
"fyrqo": patch
---

A server no longer looks for a file on the disk before it answers a page or an endpoint.

Changes (Servers): every request for a page or an endpoint asked the disk whether there is a file of that name, mostly twice. The servers of both runtimes now read the names in the folder of the build once, when they start. With one worker, a small JSON answer goes from 30,000 to 80,000 requests per second on Bun, from 10,000 to 14,000 on Node, and from 100,000 to 170,000 on the Rust server.

Changes (Servers): a page that is written into the folder of a running build (`news.html`, asked for as `/news`), or a file without an ending, is served after a restart, no longer at once. A file that is asked for with its ending and everything under `/.well-known/` is still found at once.
