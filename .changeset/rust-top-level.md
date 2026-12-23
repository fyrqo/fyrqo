---
"fyrqo": patch
---

Changes: the Rust build stops on code at the top level of a module that it cannot run. JavaScript runs a statement there, such as `PLANS.push(free)`, `setup()`, a loop, an assignment or `if (!KEY) throw …`, when it loads the module. The Rust build left it out without a word, so the app answered with other values than on the TypeScript runtime. An import that names nothing (`import './setup'`) is the same case.

**What to do** when your build stops there:

- Give a constant its whole value where it is declared: `const PLANS = ALL.filter(…).map(…)`, or `const PLANS = makePlans()`.
- Call a function that has to run once in `onStart` of `src/hooks.ts`.
- Put code for the browser into `onMount` of an island. A custom element goes into `elements` of `fyrqo.config.ts`.

Style sheets, types, a branch only browsers take (`if (typeof window !== 'undefined')`), and what a file with an island does with packages alone (`Chart.register(…)`) build as before. Apps on the TypeScript runtime see this only with `portable: true`.
