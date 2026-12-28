---
"fyrqo": minor
---

A server in Duoryn answers more of your endpoints itself: those that ask for the length of a text, cut it, fill it up,
change its case, compare it or sort by it. Each result is that of JavaScript, also for `ß`, `İ` and emoji.

Changes (Servers): with `--runtime duoryn`, endpoints with `text.length`, `text[0]`, `slice()`, `indexOf()`, `padStart()`,
`padEnd()`, `toUpperCase()`, `toLowerCase()`, `a < b` of texts and `sort()` of a list of texts are compiled. They were left
to the JavaScript. The JavaScript still answers a request where such a cut goes through an emoji.

Changes (Servers): with `--runtime duoryn`, `async` functions of the app compile where each call of them has `await` in
front. Before, one such function left the endpoint to the JavaScript. `Promise.all()`, `.then()` and `fetch()` still do.
