---
"fyrqo": patch
---

Changes (Languages): a page whose address has a dot in its last part is a page in every language, such as `/releases/1.2` or `/blog/node.js-tips`. On a Spanish page a link to it leads to `/es/releases/1.2`. The language switch goes to the same page, and its canonical link, its `hreflang` links and the sitemap name the address of each language. Before, it was taken for a file, and all of these named the page of the source language. A link to an address that ends in an extension (`/report.pdf`: a dot, then letters and digits with at least one letter) is still left as written.
