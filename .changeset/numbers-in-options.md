---
"fyrqo": patch
---

An option that the built server would not get is an error in `fyrqo.config.ts`.

Changes (Build): every command stops at an option that is `Infinity`, such as `server.limits.bodyBytes`, with `expected a number that JSON can hold`. In `fyrqo dev` it meant no limit, and the built server took the default (10 MB for an upload).

**What to do:** write a number that is large enough for your app.
