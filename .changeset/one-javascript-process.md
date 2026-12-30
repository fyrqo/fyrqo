---
"fyrqo": minor
---

Changes (Servers): a server in Duoryn that answers every route itself starts one process with the app's JavaScript, not one for each processor. On a machine with 16 threads a small server takes about 60 MB, where it took 375. `server.workers` with a number holds as before.
