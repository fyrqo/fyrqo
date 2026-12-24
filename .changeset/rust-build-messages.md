---
"fyrqo": patch
---

Changes (Rust): the Rust build warns when a function of your app reads a member that the value it is given does not have on the Rust server: `text(error)` in a `catch`, where `text` reads `error.code`, or `title(all)` in `head(all)`, where `title` reads `all.requestId`. It is `undefined` there. Until now only a member read in the `catch` or in `head` itself was checked. The build goes on, as the function may be given other values too.

Changes (Rust): two of Fyrqo's attributes on one Rust function, such as two `#[fyrqo::api(…)]`, stop `fyrqo dev`, `fyrqo build`, `fyrqo sync` and `fyrqo routes` with the file, the line and what to write. `fyrqo routes` left one endpoint out, and the build ended in a compiler error about a name that is defined twice.
