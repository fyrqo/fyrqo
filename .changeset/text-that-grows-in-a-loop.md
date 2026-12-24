---
"fyrqo": patch
---

Changes (Rust): text that a loop adds to (`for (const row of rows) csv += line(row)`) is as fast on the Rust server as in JavaScript. Every line copied all the text before it: an export of 40,000 rows took six seconds, and one of 100,000 rows did not arrive within 100.
