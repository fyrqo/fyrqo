---
"fyrqo": patch
---

Changes (Build): the check for private variables in `fyrqo/vite` covers what a Web Worker imports. It is right about more names, too: a value from `define` in your Vite config is accepted, files that `include` leaves to another plugin are not checked, and tests in Vitest may read every variable. Errors and breakpoints show the line of your component in dev and in the build.

**What to do:** if the build now stops at a worker, take the variable out of its code, or start its name with `FYRQO_PUBLIC_` if everyone may read it. When a secret was in a worker of an app you published, replace the secret.
