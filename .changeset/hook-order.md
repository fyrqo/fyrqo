---
"fyrqo": patch
---

Changes (Requests): guards and `before` hooks run from the outside in: the hooks of `src/hooks.ts`, then each layout's `guard` and its own hooks, then those of the page or endpoint. So a guard sees what the hooks around it put on `ctx.locals`, such as the signed-in user. Before, every guard ran first and found nothing there.

**What to do:** check the hooks outside a guard. They now run for visitors it refuses as well.

Changes (Rust): at an address with a page and an endpoint, the Rust runtime sends `Vary: Accept` with a guard's own answer (a redirect, say) and with the 405, as the TypeScript runtime does. So a cache in front of the app keeps the two apart.

In `sequence()`, too, a hook sees the `locals` of those before it, and what it changes on `ctx.locals` itself stays. `fyrqo dev` warns when a guard or hook reads a field that a later hook adds.
