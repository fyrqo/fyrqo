---
"fyrqo": patch
---

An island that starts keeps what the server and the visitor put on the page.

Changes (Pages): text typed into a form field of an island before its code arrived stays, and so does what the browser fills in again after Back or a reload. Once the island is live, such a field sends one `input` and one `change` event, so your handlers put the text into the state. Before, an `<input>` and a `<select>` jumped back, and a `<textarea>` showed the new text while Save sent the old one. A field nobody changed shows the state, so a saved draft is back in its `<textarea>`.

**What to do:** put `<form autocomplete="off">` around a `<select>` whose `change` opens a page or switches the language. Otherwise the browser fills in the old choice after Back, and the change runs again. The language picker in the i18n guide shows it.

Changes (Pages): the children of an island stand between two new comments in the server's HTML (`<!--…-->`, with a brace in each).

**What to do:** update snapshots of server HTML.

Changes (Pages): the data of an island with children has another mark for them (`"children":"W/…"`).

The children can be anywhere in the island now, also in a fragment or between other elements. An island that draws the part around them again takes them along, and one that hides them at its start can show them again later. Before, they could vanish. If their place can't be found, the server HTML stays and the island reports `fyrqo:island-error`. `{false}` or `{null}` as the only child counts as none, so `props.children ? … : …` works in an island.

Changes (Pages): a component among the children of an island that needs the browser becomes an island of its own on the TypeScript runtime too, as on Rust.

Changes (Pages): if the server HTML has other elements than the island wants, only that part is drawn again. The rest stays, with its focus and what was typed in it. Before, the whole island was drawn from scratch. `fyrqo:mismatch` tells of both.

Changes (Pages): every module with an island loads more `client code`: about 0.1 KB, 0.3 KB with children or a form field, 0.5 KB if it has branches with the same tag or uses components of other files. An app with all of it loads `at most 1.2 KB more` with Brotli.

Changes (Pages): `fyrqo build` can stop with `Size budget exceeded` in an app with islands that was close to its limit, because they load a little more code.

**What to do:** raise `budgets.clientJs` by what the build names.

- **Another branch.** The browser can want another branch of a condition than the server sent, for example because of a saved setting. The island now shows its own texts and attributes then. Before, those of the server's branch could stay. What a script or an extension changed in the fixed parts of an island stays, as long as the server sent the branch that the island wants.
- **Translated pages.** When Chrome or Firefox translates the page, each value shows once, and updates throw no error. Before, the old value stayed next to the new one.
- **`fyrqo/vite`.** `hydrate` takes over whatever `renderToString` renders. Before, text next to a value was lost: "Count 0" became "0". In development the console names an element whose HTML does not match its component.
- An `innerHTML`, a `<style>` and a `<script>` with a value show the state after a start as well. A static `<style>` that the browser draws keeps its `>` and `&`. The content of a `<noscript>` in an island is no longer part of the browser code.
