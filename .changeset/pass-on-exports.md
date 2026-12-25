---
"fyrqo": minor
---

Rust builds compile modules that pass on what others export: `export { a } from './a.ts'`, `export * from './a.ts'`, and an imported name exported again, also of `fyrqo` and its areas. Before, an `index.ts` like that stopped the build. Route files, `src/hooks.ts`, channels and jobs still declare their exports themselves.
