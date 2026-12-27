---
"fyrqo": patch
---

A production build also prints the check of a schema with `$ref`, `oneOf`, `allOf`, `not` or a boolean schema, for JavaScript, for Rust and for a server in Duoryn. Until now such a schema was read again for each request, or its endpoint stayed JavaScript beside a server in Duoryn. The answers stay the same, also the text and the order of what is wrong. A schema that contains itself is checked as before.

Measured with whole servers on four processors and 64 connections: a `POST` with a list of 20 objects, each one of three kinds (`oneOf`), has 61% more requests a second in Bun and 37% more in Rust. One with `allOf` and `not` has 16% more in Bun. The checks of three such schemas add 9 KB to the server's code in JavaScript and 21 KB in Rust, and a JavaScript build of the measured app takes 0.43 s in place of 0.38 s.
