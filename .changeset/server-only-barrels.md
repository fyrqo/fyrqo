---
"fyrqo": patch
---

Changes (Build): the check that keeps server-only modules out of the browser also follows files that only have `export * from`,
when the `package.json` has `"sideEffects": false`.

**What to do:** when a build stops now, it names a module that was part of your browser code before. Fix the import it
shows, and replace any secret written in that module.
