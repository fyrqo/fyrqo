---
"fyrqo": patch
---

Client navigation brings new data to what goes on from page to page.

Changes (State): with client navigation, a store in use takes what the server changed, with each page and after a form. A cart in the header shows what the action has put into it. A field that was changed in the browser keeps its value until your code calls `$commit()` or `$revert()`. Of a store with `persist`, what the device saved stays, too, unless `persist.source` says that the state is the server's. Before, a store went on with its first state until the page was loaded again.

Changes (State): a page that is made for every visitor (`prerender`, `revalidate`) says nothing of a store's field that nobody filled there. The visitor's own state counts then: the copy that the browser saved, also with `persist: { source: 'server' }`, and what the store holds since the page before. Before, such a page emptied a cart that is the server's. The script with its state has a new mark: `<script type="application/json" id="fyrqo-state" data-everybody>`.

Changes (State): a store with `persist: { source: 'server' }` is saved in the browser on the first visit, so a page that says nothing of it, or one without a connection, has a copy to show. Before, that was so only once something in it had changed.

Changes (Data): with client navigation, the `initial` that a page gives a `resource` takes the place of older data under the same `key`. A price that was saved is the new one on the page that comes next. It is fresh for `staleTime` from when the server answered, also when that page was fetched ahead. Before, the old one stayed until its `staleTime` was over.
