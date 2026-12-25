---
'fyrqo': patch
---

A value that JSON has no form for is no longer lost on its way to a Rust function, and the Rust build says more clearly what is wrong.

Changes (Rust): a call of a `#[fyrqo::export]` or `#[fyrqo::api]` function with a `Map`, a `Set`, a `File`, an `Error`, a function, `NaN` or `Infinity` in its arguments fails with a `TypeError` that names the function, the argument and the member, on both runtimes. Such a value arrived as `{}` or `null`, without a word. So does data that is nested deeper than 100 levels. A member that is a function or `undefined` is left out as before.

**What to do:** pass plain data, for example `[...map]`, `await file.text()` or `Number.isFinite(n) ? n : null`. Rust code that calls `fyrqo::bridge::call_export` or `fyrqo::endpoint::call` itself, which only the generated code does, gives the name of the function first.

Changes (Rust): the build warns about each written `any` in the code it compiles to Rust, with file, line and column, and goes on. An import that it cannot follow (a JavaScript file, a path alias, a file with another ending) is told with its cause and what to write instead.

Changes (Servers): `fyrqo start` stops with a message when a service was built for a runtime that this version of Fyrqo does not know. It started it as a JavaScript server.

Link preview images (`og`) work with `@fontsource/inter` 6, which has WOFF2 files alone: the build said that the package was not installed. `og.fonts` takes WOFF2 files too.

Changes (Apps): the service worker, `/sw.js` in the `client code`, has other short names for its variables. It does the same and is as large as before. From now on only the version of its caches changes in it when your pages or scripts change.
