---
"fyrqo": minor
---

Changes (Languages): pages and endpoints with a `search` schema compile to Duoryn, with `ctx.search` and `props.search`. The program checks the query itself. One that does not fit goes to the JavaScript, for the defaults or the 400.
