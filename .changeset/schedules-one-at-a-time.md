---
"fyrqo": patch
---

A job that is slower than its schedule does not pile up.

Changes (Data): a schedule leaves a run out while the last one waits, runs or waits for its next attempt, on both servers and for all instances together. Each run was queued, so a slow job ran behind its schedule for hours, or twice at once on several workers. The log has a line with `"event":"skipped"` for each run that is left out. On Cloudflare Queues each run is queued, as before.

**What to do:** set `overlap: true` in a `job()` whose every scheduled run counts.
