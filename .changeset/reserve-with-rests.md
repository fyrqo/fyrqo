---
'fyrqo': minor
---

Changes (Rust runtime): the CPU reserve (`server.reserve`) costs a Rust server about what it keeps free. Near the limit no request starts for about half a millisecond in five, and in between all of them run. Before, a limit let two or three quick requests run at once and the others wait for each other: a server kept a quarter of its CPU free for a reserve of a tenth, and each request cost a wake-up of another thread. On four processors a small JSON answer went from 79,000 to 99,000 requests a second. Requests that compute for long have a limit on how many run at once, as before.
