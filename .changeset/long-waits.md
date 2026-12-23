---
"fyrqo": patch
---

Changes (Servers): on the TypeScript servers, `revalidate: { every }` can be longer than 24.8 days. Such a timer ended at once, so the page was rendered again and again without a pause.

Changes (Servers): on the TypeScript servers, the `timeout` of a job can be longer than 24.8 days. Each run of such a job failed at once.
