---
"fyrqo": minor
---

An app can bring its own job queue: `drivers.queue` in `src/hooks.ts`, next to its other drivers.

Changes (Data): `drivers` takes a `queue` too: a `JobQueue` object, or a function of the environment that makes it. It takes the place of `jobs.driver`, and the notes about jobs in memory know of it. The guide promised that for `jobs.driver` in `fyrqo.config.ts`, where an object cannot reach the built server. The config now says where it goes.
