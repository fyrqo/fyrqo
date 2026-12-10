---
"fyrqo": patch
---

Request validation no longer takes quadratic time on crafted input (ReDoS): a long run of digits in a number query
param, path param or form field (`000…0x`), or an `s.string().email()` value full of dots, took seconds per request
at 100 kB. The same values pass and fail as before. `buildUrl` and the OpenAPI path of a route are linear too.
