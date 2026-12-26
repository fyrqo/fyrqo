---
"fyrqo": patch
---

`ctx.cookies.get('toString')`, and other names that every JavaScript object has, give `undefined` when the request has no such cookie. A cookie named `__proto__` can be read.
