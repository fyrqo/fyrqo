---
"fyrqo": patch
---

`fyrqo jobs send` and `fyrqo jobs retry` only write to the queue.

Changes (Apps): a job that you send or retry from the terminal is run by a server, as the guide says. Before, the command ran it itself, along with every other job that was due, with the environment of the terminal: without the server's secrets such a run failed, and used up an attempt.
