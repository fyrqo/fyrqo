---
'fyrqo': patch
---

Eight fixes where the Rust runtime and the default build differed from the TS runtime. Found by the GPT audit of 2026-12-11, findings 21, 34, 38, 41, 42, 43, 44 and 54.

- **Uploads** (21): on the Rust runtime, a file field of a `multipart/form-data` form reaches `await ctx.request.formData()`. `form.get(name)` used to be `null` for it; it is now a file with `name`, `type`, `size` and `lastModified`, read as text with `await file.text()`. Its bytes stay in the request body, which `server.limits.bodyBytes` bounds. `arrayBuffer()`, `bytes()` and `stream()` stop the build with a message. For Rust code of your own: `fyrqo::js::Value` has a new `File` variant, so a `match` on `Value` that lists every variant needs an arm for it.
- **`fetch` in a loader** (34): the build error no longer recommends `ctx.fetch`, which does not exist. It names what works today: a `rust:` function, or `portable: false` for an app that runs on the TS runtime only. The guide no longer lists `fetch` as portable. The `setTimeout` and `setInterval` error names `await sleep(ms)`.
- **`import.meta.env.DEV` and `process.env.NODE_ENV`** (38): a page that reads either no longer fails the portable check, and the Rust build gets the same values as the TS bundle: `false` and `"production"` in a build, `true` and `"development"` in `fyrqo dev`.
- **Iteration** (41): on the Rust runtime, `for…of`, array spread and array destructuring read a string by code point (they read nothing before), and a value that is not iterable throws as in JavaScript instead of looping zero times. `xs.keys()`, `xs.values()` and `xs.entries()` on an array or a string return what JavaScript returns. An object literal, a number, `null`, a `FormData` or `ctx.url.searchParams` in those places stops the build.
- **Key order** (42): on the Rust runtime, `Object.keys`, `Object.values`, `Object.entries`, spread and JSON output list an object's integer keys first, in ascending order, then the others in insertion order.
- **`replaceAll`** (43): on the Rust runtime, `$$`, `$&`, `` $` `` and `$'` in the replacement are filled in as JavaScript fills them, and an empty pattern matches between UTF-16 code units.
- **Rounding** (44): on the Rust runtime, `Math.round` is exact next to a half (`0.49999999999999994` is `0`), rounds a negative half toward +∞ and keeps `-0`; `toFixed` keeps the sign of a negative number that rounds to zero (`(-0.001).toFixed(2)` is `"-0.00"`).
- **White space** (54): on the Rust runtime, `trim()`, `parseFloat` and `Number(string)` use JavaScript's white space: a byte-order mark (U+FEFF) is trimmed, U+0085 is not. `ctx.request.text()`, `ctx.request.json()` and a stored file's `text()` drop a leading byte-order mark, as `fetch` bodies do.
