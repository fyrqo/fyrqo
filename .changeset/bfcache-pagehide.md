---
'fyrqo': patch
---

A page with client navigation goes into the back/forward cache again. The router saved the scroll position with
`history.replaceState` on `pagehide`, also when the page was being put into the cache, and Chrome evicts a page that
writes history then (Lighthouse: "Page prevented back/forward cache restoration"). It now writes it only when the
page is unloaded for good; a cached page comes back with its scroll position anyway.
