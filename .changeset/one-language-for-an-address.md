---
"fyrqo": patch
---

Changes (Languages): where all languages share one address (`routing: 'query'` and `'none'`), a prerendered page opens in the same language after a link, after Back and after a reload. The client router now chooses as a page load does: by the address, then by the saved choice and the languages of the browser in the order of `i18n.detect`. Before, it kept the language that was on screen. A reader of English who followed a link to `/?lang=es` and went back to `/about` saw Spanish there. And on a host that serves files, a link that was followed before the page's islands had loaded opened the page in the source language.

Changes (Languages): on a host that serves files, a page with languages of its own (`i18n.pages`) keeps to them when its path has letters such as `é`. The browser asked for a file in a language the page is not published in.

The router of such an app is 0.8 KB larger, and `fyrqo/i18n` is a little smaller. Apps with an address for each language, or with one language, load what they loaded before.
