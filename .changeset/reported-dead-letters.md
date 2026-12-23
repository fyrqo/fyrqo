---
"fyrqo": patch
---

`handleError` hears of a job that ends its server on every attempt.

Changes (Servers): `handleError` is called with `where: 'job'` for each dead letter, also for a job that never came to an end: one that stops its server at each attempt, or one that the build does not have. Only a line in the log told of it.
