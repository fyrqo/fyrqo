---
"fyrqo": patch
---

A database that loses a statement does not end the jobs of a server.

Changes (Data): the queue of the jobs has ten seconds for each answer, on both servers. A statement whose connection was cut without a word ended all jobs and schedules of a server until its restart, and nothing told of it. Now the log says `the queue did not answer in 10 s`, the other jobs go on, and the question is asked again. `ctx.jobs.send()` throws the same instead of waiting for good.

Changes (Data): a schedule runs its job at the next look too when the database fails in the middle of queuing it. That run was lost when the database had noted who queues it, and not the job.

Changes (Servers): with `health()`, the readiness check answers `503` with `{"status":"no queue"}` while the queue of the app's jobs answers nothing, and `200` when it is back. A server that is started with `--jobs off` does not ask the queue, and stays ready.
