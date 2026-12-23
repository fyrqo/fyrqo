---
"fyrqo": patch
---

Changes (Servers): a built server, on TypeScript and on Rust, does not start with an option it does not know, or with one that has no value: `bun dist/index.js --exlude=/admin` and `--exclude "$NOT_SET"` stop with a message. Until now they were ignored, and the server answered `/admin`. `--include` or `--exclude` given twice adds up.

**What to do:** if your app reads options of its own from the server's command line, put them after `--`: `bun dist/index.js --port 8080 -- --my-option`.
