---
"fyrqo": minor
---

Changes (Rust): `fyrqo build` for the Rust runtime stops on methods and operators that did something else there than in JavaScript, and says what to write instead. On the TypeScript runtime, `portable: true` checks the same.

**What to do:** build once, and change what the build names:

- `xs.reverse()` changes the array itself. Reverse a copy: `[...xs].reverse()`.
- `.keys()`, `.values()` and `.entries()` give an iterator. Use them in `for…of`, in `[...xs.entries()]` or in `const [a, b] = …`.
- `.get()` reads a form, `searchParams` or headers. A function that takes a form says so in its type, `(form: FormData)` or `({ form }: { form: FormData })`.
- A form's fields are read by name, `form.get('email')`: as on the TypeScript runtime, `form.email` and `{ ...form }` have none of them, and `form.entries()` can't be used.
- `toString`, `constructor`, `hasOwnProperty` and the like can't be read as fields, and an object literal can't set `__proto__`.
- Write `undefined` for a hole in an array (`[1, , 2]`), `throw new Error('text')` for `throw 'text'`, and `typeof window` for `typeof process`.

Changes (Rust): on the Rust runtime, `x++` counts when `x` holds text, `{ ...text }` spreads the characters, and errors have their JavaScript names: `e.name` is `RangeError` for `'a'.repeat(-1)`, and `SyntaxError` for `JSON.parse('{')`.

More messages of the Rust build say what to write instead: for `for (;;)`, `while`, `continue`, `in`, `instanceof`, enums, `Array.from()`, `Object.assign()`, `Intl` and others.
