---
'fyrqo': patch
---

The stylesheet is bundled and minified as written. Bun's bundler rewrote modern CSS for Chrome 80 and Safari 14 (`light-dark()` into variable toggles, `:is()` into `-webkit-any()` and `-moz-any()` copies, nesting flattened), and it has no setting to stop. That grew a stylesheet by more than a third: www.fyrqo.com's went from 321 KB to 441 KB (33.70 to 35.99 KB with brotli). Fyrqo now inlines `@import`s itself, keeping their layer, supports and media conditions, and reads `url()` assets as before. Every browser Fyrqo supports (Baseline Widely available) reads the CSS as written.
