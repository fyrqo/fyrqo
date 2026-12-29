---
"fyrqo": minor
---

Changes (Languages): much more TypeScript compiles to Duoryn, in endpoints, pages, hooks and the functions that they call:

- Lists, objects, maps and sets that a function builds up in place. Tuples, objects used as tables, unions of objects, unions of texts and numbers, and values that may be `null` as well as `undefined`.
- Functions as values, functions in others that call themselves, and type parameters.
- Bit operators, `BigInt`, dates in UTC, regular expressions, and the formats of `Intl` and `fyrqo/fmt` in every language.
- `value as Type` and `value!`, which the program checks.
- `problem()`, a status that is worked out, functions that give an answer, and the `url` of a request in the hands of functions and components.
- Stores with `scope: 'browser'`, data for custom elements, a `<For>` with a `key`, and values that come from a package.

Changes (Servers): code without a Duoryn form that stands on one side of a test, as in `{open && <Code />}`, no longer keeps a route in the JavaScript. The program answers the route, and only a request that gets to such code goes to the JavaScript. The build lists these places.

Changes (Rust): a component sees that it was given a function for the browser. `props.onClear && <button onClick={props.onClear}>` drew no button on a Rust server. The bit operators, `text.replace('a', 'b')`, `Object.fromEntries()`, `Object.hasOwn()`, `Object.freeze()`, `Number.isSafeInteger()`, `Number.isFinite()` and `Number.isNaN()` compile to Rust now.
