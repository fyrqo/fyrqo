---
"fyrqo": patch
---

A scheduled run that falls into a restart is made up for.

Changes (Data): with `jobs.driver: 'database'`, or a queue of your own whose locks hold for all instances, a server that starts runs a job whose scheduled time came while no server was there: the latest one, once for all instances, and the log says so. A job for 2 o'clock did not run on a night when the server was restarted at that time. A schedule that is new or has changed runs at its next time, and `fyrqo dev` makes no run up.

Changes (Data): when the clock of a machine is set back while the server runs, the next scheduled runs come by the new time. The server waited until the clock had reached the old time again: on a machine that started with its clock some hours ahead, no schedule ran for these hours.
