---
"fyrqo": patch
---

Computeds and `app` stores work on the server as they do in the browser, and an effect no longer wakes itself.

Changes (State): an effect that writes what it reads runs once for each change, as in 0.21. Its own write does not run it again, and neither does a computed's. Everything else that reads the signal runs. In 0.22.0 such an effect ran until the value settled, or stopped after 100 runs with an error that could take its island with it.

**What to do:** if an effect relied on its own write to run again, for example to work through a list one item at a time, use a loop in the effect.

Changes (State): an `app` store belongs to no request, also when a page is the first to use it. Its computeds, effects, `persist`, `sync` and `$subscribe` go on for every request after that. `useStore` of a `request` or `session` store in its `setup` or its effects gives a fresh instance, not the one of the first visitor.

**What to do:** if the `setup` or an effect of an `app` store used a `request` or `session` store, write what it needs into the `app` store from a hook or a loader.

Changes (State): a computed in a page runs once however often the page reads it, and shows what the page wrote. In 0.22.0 a computed of a module or an `app` store ran at every read, and one made in the page kept its first value.

Changes (State): a computed of a module or an `app` store that reads something of the request (a `request` or `session` store, a preference, the language) has its own value for each request, also in endpoints, loaders and hooks.

- **Effects that keep waking each other** still stop after 100 runs. The error now shows the start of their code.
- **An effect that a request makes** in a hook, a loader or an endpoint runs in that request, whoever writes what it reads.
- **`linked`** gives `compute` the value that was written last as the previous one, also when nothing read it since.
