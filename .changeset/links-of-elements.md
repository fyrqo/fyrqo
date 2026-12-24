---
"fyrqo": patch
---

Changes (Languages): the links of a custom element follow the page's language, as those of `<a>` do, when its manifest is in `i18n.manifests` and declares the attribute as `href`, `action` or `formaction`, or marks it `link: true`. On an Arabic page `<x-nav-item href="/customers">` leads to `/ar/customers`. Before, it opened the page in the source language.

**What to do:** nothing, unless such an attribute is no link: mark it `link: false` in the manifest, or write `data-locale="off"` on the element.
