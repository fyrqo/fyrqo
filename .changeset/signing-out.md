---
"fyrqo": patch
---

Changes (Pages): with client navigation, what the browser kept for a session ends with it, after `ctx.session.destroy()` and after `ctx.session.regenerate()`. The router removes the results that `resource` saved under a `cacheKey` in session and local storage. Then the browser loads the next page as a document, so the stores, the data and the pages in memory end too. Back loads the page again that was open. Before, all of it went on until the page was loaded again.

**What to do:** read "Signing out" in the sessions guide. It says what is left for your app: what a store saved, results in a storage of your own, other tabs, and a sign-out by a call of your own.

Changes (Requests): a request of the client router (`x-fyrqo-nav: 1`) that ended the session or gave it a new id is answered with the header `x-fyrqo-nav: session`. A redirect is a `204` with its `Location` then, on both servers. (Not a `307` or `308` after a form, which is sent again to where that leads.)
