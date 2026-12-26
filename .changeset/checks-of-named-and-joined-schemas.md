---
"fyrqo": patch
---

A production build also prints the check of a schema with `$ref`, `oneOf`, `allOf`, `not` or a boolean schema, for JavaScript, for Rust and for a server in Duoryn. Until now such a schema was read again for each request, or its endpoint stayed JavaScript beside a server in Duoryn. The answers stay the same, also the text and the order of what is wrong. A schema that contains itself is checked as before.

Measured with whole servers on four processors and 64 connections: in Bun, a `POST` with a list of 20 objects, each one of three kinds (`oneOf`), has 60% more requests a second, one with two named addresses (`$ref`) 12%, and one with `allOf` and `not` 11%. In Rust the list has 18% more, and the other two stay within what differs from run to run. The checks add 9 KB to the server's code for the three schemas in JavaScript and 21 KB in Rust. The time of a build stays the same.
