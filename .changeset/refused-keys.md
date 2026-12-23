---
"fyrqo": patch
---

A refused request does not use up its `Idempotency-Key`, and keys in memory have a limit.

Changes (API): a refusal (400 to 499) is not kept for its `Idempotency-Key`, on both servers. The next request with the key runs, also a corrected one, and the typed client gets past a handler that is busy once. Before, each repeat got the same refusal for a day, and a corrected request a `422`.

**What to do:** where a handler writes something and refuses afterwards, let it refuse first. A repeat runs it from the start.

Changes (Data): `ctx.kv` in memory keeps the `Idempotency-Key`s of about 25,000 requests and at most 32 MB in each process, on both servers. Then it drops the oldest, and says so once in the log. There was no limit, and each new key took about 1 KB for a day.
