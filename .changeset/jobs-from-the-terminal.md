---
"fyrqo": patch
---

`fyrqo jobs send` and `fyrqo jobs retry` only write to the queue.

Changes (Data): a job that you send or retry from the terminal (`fyrqo jobs send`, `fyrqo jobs retry`) is run by a server, as the guide says. Before, the command ran it itself, along with every other job that was due, with the environment of the terminal: without the server's secrets such a run failed, and used up an attempt.

**What to do:** if a script of yours sends jobs like this and no server runs them, start one with [`--jobs only`](/docs/jobs#where-jobs-run). Until then they wait in the queue.
