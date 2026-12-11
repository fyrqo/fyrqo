---
'fyrqo': minor
---

The folders Fyrqo reads by convention can be renamed: `routesDir` (default `routes`), `channelsDir` (`channels`) and `hooksFile` (`hooks`), each a place inside `srcDir`, on both runtimes. On the Rust runtime a file is the middleware module or a channel by where the app keeps it, so a `hooks.ts` elsewhere in the sources is an ordinary module.
