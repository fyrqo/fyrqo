---
"fyrqo": patch
---

`href()` gives the address that answers. With `app.trailingSlash: 'always'`, `href('/contact')` is `/contact/`, in pages, islands and on a Rust or Duoryn server alike. It gave `/contact`, and each click on such a link went through a redirect.

Changes (Pages): with `app.trailingSlash: 'always'`, links made with `href()` end with the slash.

**What to do:** if your code adds the slash to a link of `href()` itself, take it out.
