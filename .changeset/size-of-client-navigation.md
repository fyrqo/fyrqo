---
"fyrqo": patch
---

Changes (Pages): an app with client navigation loads other `client code` than before, `at most 1.9 KB more` with Brotli. Most of it is in the router: what keeps the focus, the place of the reader, frames, shadow roots and what other scripts added over a change of page. The rest is in the stores.

Changes (Pages): the small inline script that starts islands is another one: `<script type="module"…requestIdleCallback…</script>`. A policy that Fyrqo writes has its new hash.

**What to do:** when you list that hash in a policy of your own, take the new one from `dist/security/scripts.json` (the reason there is `loader`).

Changes (Build): `fyrqo build` can stop with `Size budget exceeded` and a line such as `client JS … > budget …`, where the budget was set close to the size of the app.

**What to do:** raise `budgets.clientJs` in `fyrqo.config.ts` by what the message says.
