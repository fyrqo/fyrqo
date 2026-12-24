---
"fyrqo": patch
---

`console.log` writes on the Rust server.

Changes (Rust): `console.log`, `info` and `debug` in a loader, an endpoint, a hook or a job write a line to the standard output of the Rust server, and `console.warn` and `error` to its standard error. They wrote nothing, so an app's own log was empty in production. An object or a list is written as JSON, with the name and message of an error in it. An argument that Rust can't compile, such as `new Date()`, still doesn't stop the build: the line has its code in place of its value, and the build says so.
