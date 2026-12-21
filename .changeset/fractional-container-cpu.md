---
'fyrqo': patch
---

Use the tightest visible Linux cgroup v2 CPU quota for `server.reserve` on Bun, Node, Deno and Rust. Servers with less than one core now measure usage against the CPU time allocated to them. The quota check runs at startup.
