---
"fyrqo": patch
---

The Rust server answers more requests under full load, and keeps a tenth of the processors free as before (`server.reserve`). It let in one quick request at a time or two, and so used 80% of four processors on average. Now it comes to the 90% that it may use. Measured on four processors with 64 and 256 connections: a `POST` with a checked body 37% and 20% more requests a second, and the slowest one in a hundred after 2.6 ms in place of 4.9 ms, and 9.7 ms in place of 19 ms. A small JSON answer has 13% and 20% more. Below that load nothing changes.

Calls of `.duo` functions from a Rust server wait less for each other: a process gets the next call as soon as it has answered one. Calls that take 0.9 ms are 16% more a second, very short ones 8%.

Two things stay as they are on purpose. A Rust server on four processors has three processes for these functions, so that a tenth of the machine stays free. And a process has one call at a time, so that a function that stops ends only its own call: many very short calls at once are slower than WebAssembly in Bun.
