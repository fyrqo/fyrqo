---
"fyrqo": patch
---

Client navigation brings new data to what goes on from page to page.

Changes (State): with client navigation, a store in use takes what the server changed, with each page and after a form. A cart in the header shows what the action has put into it. A field that was changed in the browser keeps its value until your code calls `$commit()` or `$revert()`. Before, a store went on with its first state until the page was loaded again.

Changes (Data): with client navigation, the `initial` that a page gives a `resource` takes the place of older data under the same `key`. A price that was saved is the new one on the page that comes next. Before, the old one stayed until its `staleTime` was over.
