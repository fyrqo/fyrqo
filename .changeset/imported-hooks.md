---
'fyrqo': patch
---

A page or layout is no longer an island because of a function that its file imports. In 0.22.0 every imported function named `use…` made the component that calls it an island, also a plain helper such as `useTexts()`. An island's props are written into the HTML, so a page or layout that called one sent everything its loader returned to the browser. This release does not.

- **Route files** (`+page.tsx`, `+layout.tsx`, `+error.tsx`, `+404.tsx`, `+loading.tsx`) are islands only for what their own source has: an event, a `ref`, a call such as `signal()`, or `'use island'`. This was so in 0.21.0 too.
- **Other components** are islands for an imported hook only when it uses signals, a store or another reactive function of Fyrqo. A component of another file that a route file exports as its page or layout follows this rule too: if it is an island, it gets everything the loader returns. The build follows the import through your files, re-exports, tsconfig `paths` and packages. The browser build, both server builds, `fyrqo/vite`, `fyrqo check` and `fyrqo/test` give the same answer, and in dev an edit of the hook changes it at once.
- **New warnings** in `fyrqo build`, `fyrqo dev` and `fyrqo check` name a page that calls a hook with state and a component whose hook could not be read. Both stay plain HTML. They also name a page or layout that comes from another file and is an island because of a hook, if its route has a loader.
- **New lines in the log**, `island by hook: …`, name the components that only a hook makes islands: all of them in `fyrqo build`, and in `fyrqo dev` those that an edit adds.

What to do: build once, and read the warnings and the `island by hook` lines.

- **A page that must change in the browser** and gets its state from a hook needs `'use island'`, and its loader data is then sent to the browser. It is better to move that part into a component of its own and pass it only what it shows.
- **A page or layout from another file** that the build names: return only what it shows, or move the interactive part into a smaller component. If this is meant, add `'use island'` to it, and the warning is gone.
- **New islands.** A component that calls a hook with state as `cart.useCart()`, or a function that it imports under a hook's name (`import { cart as useCart }`), was plain HTML and is an island now. Its props are in the HTML from now on. The `island by hook` lines name it: pass it only what it shows.
- **Islands that stay plain HTML now.** A hook that uses none of Fyrqo's reactive functions makes no island any more, also when it returns event handlers or a `ref`, or listens to the document. The same goes for a hook that takes its signals out of a `Map` or an `import()`. No warning names these components: add `'use island'` to one that has to work in the browser.
- **A build that stops.** A component that is not a top-level function of its own, such as one inside `memo(…)` or an object, cannot be an island. If it calls a hook with state in one of the two ways above, the build now says "Declare interactive components as named top-level functions or arrows". Give it a name and a top-level function.

If you deployed pages with 0.22.0 that call an imported `use…` helper, deploy them again and purge the cached copies.

On the Rust runtime, and with `portable: true`, a component that is no island any more must be portable server code. If it is not, the build stops and names the line.
