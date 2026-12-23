---
"fyrqo": patch
---

A `mutation` that worked is never applied again over the server's answer. Before, if an earlier write was refused after the new list had arrived, the saved row was there twice. If a later write added a row in `reactive` state and the visitor typed in it, the text stays when an earlier write is refused. Client code: 0.2 KB more (Brotli) for apps that use `mutation`.

Changes (State): when the server refuses a write, and something else has changed a signal since that `optimistic` changed, the resources under `invalidate` are fetched again, and the server's answer replaces what the page shows. Before, the refused change stayed on the page as if it was saved.

**What to do:** give `invalidate` a list of keys (`invalidate: [['todos']]`). A function is only called after a write that worked: without a list, the refused change still stays, and `fyrqo dev` warns.

Changes (State): an error thrown in `optimistic` is the error of the write, as one in the write itself: `run()` gives `undefined`, `error` has it, and what `optimistic` had changed is undone. Before, `run()` rejected and `pending` stayed `true`. A write that worked is not undone when `invalidate` throws.

**What to do:** nothing, unless your code catches errors of `run()`. Read `error` instead.
