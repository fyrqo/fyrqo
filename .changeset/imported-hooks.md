---
'fyrqo': patch
---

A page or layout is no longer an island because of a function it imports. In 0.22.0 every imported function named `use…` made the component that calls it an island, also a plain helper such as `useTexts()`. An island's props are written into the HTML, so a page or layout that called one sent everything its loader returned to the browser. This release does not.

- **Route files** (`+page.tsx`, `+layout.tsx`, `+error.tsx`, `+404.tsx`, `+loading.tsx`) are islands only for what their own source has: an event, a `ref`, a call such as `signal()`, or `'use island'`. This was so in 0.21.0 too.
- **Other components** are islands for an imported hook only when it uses signals, a store or another reactive function of Fyrqo. The build follows the import through your files, re-exports, tsconfig `paths` and packages. A hook called as `cart.useCart()` now counts as well. The browser build, both server builds, `fyrqo/vite`, `fyrqo check` and `fyrqo/test` give the same answer, and in dev an edit of the hook changes it at once.
- **New warnings** in `fyrqo build`, `fyrqo dev` and `fyrqo check` name a page that calls a hook with state, and a component whose hook could not be read. Both stay plain HTML. The build also lists the components that only a hook makes islands.

What to do: build once and read the warnings. A page that relies on such a hook to change in the browser needs `'use island'`, and its loader data is then sent to the browser. It is better to move that part into a component of its own and pass it only what it shows. If you deployed pages with 0.22.0 that call an imported `use…` helper, deploy them again and purge the cached copies.

On the Rust runtime, and with `portable: true`, a component that is no island any more must be portable server code. If it is not, the build stops and names the line.
