---
'fyrqo': patch
---

Changes (Pages):

- `fyrqo dev` follows `css.split`: a page loads the stylesheets that the build gives it, also after a client navigation. It loaded the CSS of the whole app, so a page that misses its stylesheet looked right until it was built.
- With `css.split`, the build warns about a prerendered page that uses a class whose rules are bundled for other routes only. It names the class, the stylesheet, the component and the page. `css.missing: 'error'` stops the build, and `false` turns the check off.
