---
"fyrqo": patch
---

Changes (Pages): with client navigation, what other scripts add to `<head>` and `<body>` stays when another page opens: a chat, a consent banner, the styles that a library writes once, and classes and attributes on `<body>`. Before, all of it was gone after the first link. What a page brought still goes with that page, also when a script moved it into `<body>`. What an island or a custom element of a layout moved there out of itself, such as the panel of a menu, stays with it.

**What to do:**

- When your code adds something to `<head>` or `<body>` for one page only, or a class to `<body>`, take it away as that page is left, for example with `onCleanup` in the island that added it. Otherwise there is one more of it after each visit.
- What a script other than an island adds while the document is still loading (before `DOMContentLoaded`) counts as the page's. Put `data-fyrqo-keep` on it to keep it.
