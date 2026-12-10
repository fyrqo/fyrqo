---
'@fyrqo/router': minor
'@fyrqo/realtime': minor
'@fyrqo/server': minor
'fyrqo': minor
---

`ctx.platform` is typed: it is the new `Platform` interface (exported by `fyrqo` and `fyrqo/server`), empty until an adapter's generated declarations fill it in. Casts written for `unknown` keep compiling. Channel handlers get it too, as `conn.platform`.
