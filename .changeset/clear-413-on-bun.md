---
"fyrqo": patch
---

Changes (Servers): on Bun, the `413` for a body over `server.limits.bodyBytes` says what the limit is, as in `fyrqo dev` and on the other hosts: `{"status":413,"message":"Request body is larger than … bytes"}`. It had no body when the option was set.
