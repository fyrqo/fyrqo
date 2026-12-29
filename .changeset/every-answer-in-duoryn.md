---
"fyrqo": minor
---

Changes (Servers): a server in Duoryn follows `etag()`, `compression()`, `profile()` and `api.version` itself, and `server.fetch` keeps no route from it. An app with one of them had all of its routes answered by the JavaScript. The options that only the JavaScript can follow still do that: `encodings`, a `dynamic` level and some patterns for `types` of the compression, and `profile({ slow })`. The program also sends the app's files with `compression()` on: the process beside it compresses a file once, and from then on the program sends the copy itself. Prerendered pages and endpoints are files for the program too, unless the app has `i18n`. `api.validateResponses` is checked by the program, with the same answer and the same line in the log. `security`, `deprecated` and `sunset` of `route()` keep no endpoint from it either, and `rateLimit` keeps only the routes that it counts.

Changes (Languages): more code compiles to Duoryn: public variables (`import.meta.env.FYRQO_PUBLIC_…`), `process.env` and `ctx.locale`, `<style>` and `<script type="application/ld+json">` with a text that is worked out, and lists that grow in a loop with `push()` and `unshift()`. Pages with custom elements are compiled too. The build names the first reason why a route stays JavaScript, with its file and line, where it named only the function in between.

Changes (Servers): `compression()` on Bun, Node and Deno keeps the compressed copy of each file, also of those in `public/` and of prerendered pages, as the Rust server does. It compressed them anew for each visitor. A file that is replaced while the server runs gets a new copy.
