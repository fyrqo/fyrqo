---
"fyrqo": patch
---

Changes (Servers): on a full machine, a server in Duoryn refused quick requests at once with a 503 while many others waited for the JavaScript. The limit of `server.queue` now counts only the requests that wait for their turn, so these wait for a moment and are answered.
