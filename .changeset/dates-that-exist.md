---
"fyrqo": patch
---

Changes (API): `s.string().date()`, `s.string().datetime()` and the JSON Schema formats `date` and `date-time` take only a day and a time that exist, on both servers. They looked at the digits alone, so `2026-02-30` and `2026-12-14T25:61:00Z` reached the handler. A request with one gets a 400 now.
