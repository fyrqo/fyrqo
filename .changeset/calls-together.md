---
'fyrqo': minor
---

On the JavaScript server, a call of a Duoryn or Rust function costs less. The calls of all requests that came together are handed over together; before, each one woke the program or a thread of its own, which took longer than everything else about a short call. An endpoint that calls a short Duoryn function answers about 30% more requests per second on Bun, one that calls a short Rust function about 20% more.

<!-- docs: none, nothing to write or to configure differently -->
