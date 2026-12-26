---
"fyrqo": patch
---

JavaScript servers keep a field named `__proto__` in the data that goes to the browser, and a param of that name (`/[__proto__]`) in `params`, as the Rust server does. Both were left out.

Changes (Pages): an app with islands loads other `client code` for it, `at most 0.1 KB more` with Brotli.
