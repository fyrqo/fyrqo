---
'fyrqo': patch
---

The stylesheet is bundled and minified as written. Bun's bundler rewrote modern CSS for Chrome 80 and Safari 14 (`light-dark()` into variable toggles, `:is()` into `-webkit-any()` and `-moz-any()` copies, nesting flattened), and it has no setting to stop. That nearly doubled a stylesheet: Prismora's came out at 442 KB instead of about 230 KB. Fyrqo now inlines `@import`s itself, keeping their layer, supports and media conditions, and reads `url()` assets as before. Every browser Fyrqo supports (Baseline Widely available) reads the CSS as written.
