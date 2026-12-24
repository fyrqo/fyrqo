---
"fyrqo": patch
---

Changes (API): `handleError` hears of unexpected errors in a channel's functions, `join` and `leave` included, with `where: 'channel'`. Before, they were only in the log. On Cloudflare, where channels run in a Durable Object, that stays so.

**What to do:** if you compare `where` with every value it can have, add `'channel'`.
