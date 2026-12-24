---
"fyrqo": patch
---

`handleError` hears of a job that ends its server on every attempt.

Changes (Servers): `handleError` is called with `where: 'job'` for a dead letter that never came to an end too: a job that stops its server at each attempt, or one that the build does not have. Only a line in the log told of it.
