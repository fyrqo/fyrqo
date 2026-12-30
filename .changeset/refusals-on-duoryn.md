---
"fyrqo": patch
---

Changes (Servers): a server with `--runtime duoryn` recovers from visitors who ask again at once after a 503. To refuse them takes time of the machine, and that time counted against the requests that had been let in. So fewer started with each look, which made more refusals. Now it is counted apart, and those let in keep at least half of what the server may use.
