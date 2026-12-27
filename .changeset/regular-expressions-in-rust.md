---
"fyrqo": minor
---

`fyrqo build --runtime rust` compiles regular expressions: `test`, `match`, `matchAll`, `replace`, `replaceAll`, `search`
and `split`, with the results of JavaScript. Before, a file with one stayed JavaScript. An expression that the Rust
server can't match in the same way, such as one with a look ahead, is still refused, and the message says why and what
to write instead. The page What compiles to Rust
lists them. The server of an app that has a regular expression is about 1 MB larger; that of any other app is
not.
