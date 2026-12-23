---
"fyrqo": patch
---

A stop lets the answers that are still streamed end before `onStop` runs.

Changes (Servers): `onStop` runs once a streamed answer has ended, such as a CSV export that reads its rows while it goes out. It ran as soon as the handler had returned the answer, so a database that `onStop` closes was gone in the middle of the export. Event streams (`text/event-stream`) and WebSockets may never end, and nothing waits for them.

Changes (Servers): on Deno, a stop ends the event streams that are still open, and the process ends with exit code 0. It ended with 1 and an uncaught `BadResource`.
