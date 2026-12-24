---
"fyrqo": patch
---

A database that is away for a moment loses no job.

Changes (Data): with `jobs.driver: 'database'`, a job runs once when the database fails while the server takes it or notes its end. Such a job waited for its lease and spent an attempt: it ran late or twice, and with `retry: { attempts: 1 }` it became a dead letter. The server takes the due jobs with one statement now (`UPDATE … RETURNING`), and tries again to note a run that has ended, for the last time when it stops.

**What to do:** with a `Database` of your own for the jobs, let its `query` write too. One that sends `query` to a read-only copy cannot take jobs.

Changes (Data): with `jobs.driver: 'database'`, a job whose payload in the table is not JSON (after a repair by hand) becomes a dead letter that says so. On the TypeScript runtime it kept the jobs next to it from running, and on the Rust runtime it ran without its payload.

Changes (Data): the end of a run that reaches the queue late, or a second time, changes nothing once a later run has the job. When a database answers after more than ten seconds, the end is noted again, and the late note could end the next run too early or let it lose an attempt.
