---
"fyrqo": patch
---

Changes (Rust): `fyrqo build` for the Rust runtime stops with `Only imports, exports, types and declarations are portable at the top level of a module` where a module runs a statement when it is loaded: `PLANS.push(free)`, `setup()`, a loop, an assignment, `if (!KEY) throw …`. So does the import of a package that names nothing (`import 'dotenv/config'`). The Rust build left such code out without a word, and the app answered with other values than on the TypeScript runtime.

**What to do:**

- Give a constant its whole value where it is declared: `const PLANS = ALL.filter(…).map(…)`, or `const PLANS = makePlans()`.
- Call a function that has to run once in `onStart` of `src/hooks.ts`.
- Put code for the browser into `onMount` of an island. A custom element goes into `elements` of `fyrqo.config.ts`.

What is nothing for a server to do builds as before: a style sheet, a branch that only browsers or `fyrqo dev` take (`if (typeof window !== 'undefined')`, `if (process.env.NODE_ENV !== 'production')`), a line for the log, and what an island's file, or one that only such files import, does with packages alone (`Chart.register(…)`). A module of yours can be imported for its constants (`import './setup'`). An app on the TypeScript runtime sees all this only with `portable: true`.
