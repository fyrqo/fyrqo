---
"fyrqo": patch
---

Changes (Languages): the home page in the source language has an address of its own where `/` opens in the reader's language (`prefix-except-source`, the default routing): `/en`. A link that names the source language, `<a href="/" hreflang="en">` or `l('/', 'en')`, leads there, and so does `navigateLocale('en')`. Before, `/en` led to `/`, and `/` to `/es` in a browser that asks for Spanish, so its reader could open the English page only after `setLocale('en')` had written the cookie. That one still goes to `/`, and the canonical link and the sitemap still name `/`. The same holds for every page in `i18n.neutralPaths`.

Changes (Languages): a language menu, and every other link to the home page that names the source language, has that address: `<a href="/en" hreflang="en"…>`. It was the address without a language. A link that names no language keeps its address.

Changes (Languages): prerendering writes one more `file` with the home page in the source language, for that address: `/en.html`. So it does for each page in the list of neutral paths.
