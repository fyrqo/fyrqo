---
"fyrqo": patch
"create-fyrqo": patch
---

Changes (Pages): Prismora's elements work in a production build with `securityHeaders({ preset: 'strict' })`, which every new app has. They are built with Lit, which makes a Trusted Types policy named `lit-html`. The strict preset allows only the policy `fyrqo`, so the browser stopped the elements, and dev showed nothing because it sends no such list. `bun create fyrqo --with prismora` and `fyrqo add prismora` now put `lit-html` and `prismora` on the list.

**What to do:** in an app that has Prismora already, run `fyrqo add prismora` once.

`fyrqo build` warns when a library or your own browser code makes a Trusted Types policy that your Content-Security-Policy does not allow. The warning names the policy, the file and the line to add. An app that uses Lit in another way sees it too: add the name to `csp: { 'trusted-types': [...] }`, and keep `fyrqo` there.
