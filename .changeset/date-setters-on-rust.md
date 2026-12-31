---
"fyrqo": patch
---

Changes (Rust): a date in a `const` may change: `day.setUTCDate(day.getUTCDate() + 1)`, `day.setUTCHours(0, 0, 0, 0)` and the other `setUTC…()` methods, and `setTime()`. The build stopped at them before. `setDate()` and the others in the zone of the server still stop it, and the message names the method in UTC.
