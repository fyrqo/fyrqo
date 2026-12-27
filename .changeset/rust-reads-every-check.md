---
'fyrqo': patch
---

A build for Rust compares the hooks, rules and limits of every route, layout, channel and the hooks file with those that the app has when it runs, and stops where it can't read them. A quoted name, `{ 'before': [auth] }`, is read too.

Changes (Build): a build for Rust stops when `before`, `after` or `rules` of `route()` come from a constant, a spread or a contract, when a spread or a second key after them may replace them, when other code changes a list of hooks, when a handler of a channel such as `join` is made by a call, and when `route()`, `implement()` or `background()` is a function of the app's own.

**What to do:** write the hooks in the `route()` itself, after any spread, `route({ ...docs, before: [auth] }, …)`, and a channel's handler as a function of its file, `export function join(conn) { … }`. Give an own function another name. The build names each place.
