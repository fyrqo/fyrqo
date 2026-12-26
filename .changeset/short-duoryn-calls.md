---
'fyrqo': patch
---

Many short calls of `.duo` functions at the same time are up to twice as fast. While all processes of the Duoryn program are busy, a short call is sent before the ones ahead of it have their answer, so a process goes from one to the next without a wait. A server on four processors, with 64 connections and one call in each request: 176,000 requests a second in place of 84,000 on Rust, and 150,000 in place of 123,000 on Bun.

A call that stops its process or never ends still fails alone. Those behind it have not begun by then and go to another process, so none runs twice.
