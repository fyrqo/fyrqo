---
"fyrqo": minor
---

New command `fyrqo packages`: checks which npm packages of the app compile to Rust, says why the others stay JavaScript, and writes the result to `fyrqo.packages.json`, a sorted file made to be committed. `--check` fails in CI when it is out of date. This is a report: builds do not use it yet.
