---
"fyrqo": minor
---

Methods of strings, arrays and numbers do the same in the Rust build as in JavaScript, or they stop the build and say what to write instead.

- `.reverse()` changes the array itself, so it needs a copy: `[...xs].reverse()`.
- `.keys()`, `.values()` and `.entries()` give an iterator: use them in `for…of`, in `[...xs.entries()]` or in `const [a, b] = …`.
- `.get()` reads a form, `searchParams` or headers. A function that takes a form says so: `(form: FormData)`.
- `toString`, `constructor`, `hasOwnProperty` and the like can't be read as fields, and an object literal can't set `__proto__`.
- Holes in an array (`[1, , 2]`), `throw 'text'` and `typeof process` stop the build.
- `x++` counts when `x` holds text, `{ ...text }` spreads the characters, and errors have their JavaScript names: `e.name` is `RangeError` for `'a'.repeat(-1)`, and `SyntaxError` for `JSON.parse('{')`.
