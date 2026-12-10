---
"fyrqo": patch
---

`date()` from `fyrqo/fmt` (TS and Rust) and `buildPath`/`href` run in linear time: a pattern with many unclosed `[`,
or a `[...rest]` value with a long run of `/`, was quadratic. Output is unchanged.
