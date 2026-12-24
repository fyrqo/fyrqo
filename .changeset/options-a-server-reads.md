---
"fyrqo": patch
---

Changes (Servers): a built server, on TypeScript and on Rust, does not start with an option it does not know, or with one that has no value: `bun dist/index.js --exlude=/admin` and `--exclude "$NOT_SET"` stop with a message. Until now they were ignored, and the server answered `/admin`. `--include` or `--exclude` given twice adds up.

**What to do:** if your app reads options of its own from the server's command line, put them after `--`: `bun dist/index.js --port 8080 -- --my-option`. `fyrqo start` hands on what follows a `--`, too. An option of the server after a `--` stops it. Some package managers hand on the `--` that you write for them: write `pnpm start --port 8080` in place of `pnpm start -- --port 8080`.

Changes (Servers): a Rust server does not start when `PORT` is no port, as the TypeScript one. It listened on 3000 without a word, also for `8080` with a space after it, which `set PORT=8080 && app` gives on Windows: that is 8080 now. On both servers a port is written in digits, so `--port 1e3` is refused.
