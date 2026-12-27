---
'fyrqo': patch
---

On Deno, an answer with a control character in a header value is a 500 for its request, with a line in the log, as on Node and the Rust server. An example is `redirect()` to an address with such a character.

Changes (Servers): on Deno an answer whose header value has a control character is a 500, and the server goes on.
