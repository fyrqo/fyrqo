---
"fyrqo": patch
---

Client navigation, `refresh()`, a form that is answered on its page and a language switch keep an island with children when its props are the same. Its state stays, and its children are changed in place, so what was typed in a form among them stays too. Before, other children started the island again: an app shell that is an island around the page closed its menu on every page.

Changes (Pages): with client navigation, an island with children goes on from page to page, where it started again before when they were others. In the server's HTML its element has a tag of them, `data-k`.

**What to do:**

- An island that looked for elements among its children when it started has to look again when it needs them.
- An island that has to start again for another record gets that as a prop: `<Gallery product={product.id}>`. With the same props it keeps its count, its chosen tab or its selected rows.
- A `+layout.tsx` that is an island itself still starts again on every page, because the address is one of its props. To keep its state, move it into a component that the layout renders around the page.

Children that arrive late (`<Suspense>` with `defer()`) are always those of the page that is open. Before, an island could show those of the page before. An island that hides its children takes all of them away, also the ones that arrived after it started, and shows them again.

An island that waits for its start, for example with `client:interaction`, is in the new language as soon as the visitor switches. Before, it kept the text of the language before until it started.
