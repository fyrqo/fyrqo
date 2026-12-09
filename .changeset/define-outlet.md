---
'@fyrqo/dom': patch
---

`<fyrqo-outlet>` (client navigation) is a defined custom element: it matched `:not(:defined)` forever, so code waiting for every element of a page to be defined never finished, and a `:not(:defined) { visibility: hidden }` rule hid the page.
