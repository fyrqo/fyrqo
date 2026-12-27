---
'fyrqo': patch
---

Every server takes one valid `Host`.

Changes (Servers): a request with two `Host` lines, or with a value that is no host, gets a 400 also on Deno, Node, the Rust server and versions of Bun before 1.5.
