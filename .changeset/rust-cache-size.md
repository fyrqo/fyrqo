---
"fyrqo": minor
---

`rust.cacheBytes`: the folder that all Rust builds on a machine share, `~/.cache/fyrqo/cargo-target`, stays below a size, 10 GiB by default (RFC 0053). After a build that finds it larger, what no build has used for the longest time is removed. It had no limit before, and grew with each app and each version of a crate. A `rust.targetDir` of your own is left alone unless you set the size too; `0` removes nothing.
