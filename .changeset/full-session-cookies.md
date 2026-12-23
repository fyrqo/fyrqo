---
"fyrqo": patch
---

A session that is too large for its cookie is an error, not a loss.

Changes (Requests): a request that puts more into `ctx.session` than its cookie can hold fails with a `500`, on both servers, and the log names the size and the largest values. Browsers take 4,096 bytes, about 2,900 letters once encrypted, and drop a larger cookie without a word. So the answer said that all was well, and the next page showed the values from before. `fyrqo dev` warns from 3,000 bytes on.

**What to do:** where a session holds what visitors type, such as a form in several steps or a `scope: 'session'` store, use `sessions({ store: 'kv' })`.

Changes (Data): a session store of your own may return the very object it keeps (a `Map`). A request changes a copy of it, and `set()` gets the change once the answer is ready. The object changed at once, also when the request failed.
