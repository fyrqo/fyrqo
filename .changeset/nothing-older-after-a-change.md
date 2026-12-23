---
"fyrqo": patch
---

After a visitor's own change, a link shows the page as it is now, not a copy that was made before the change.

Changes (Requests): in document mode, the answer to a POST, PUT, PATCH or DELETE that worked has the header `Clear-Site-Data: "prefetchCache", "prerenderCache"`, on both servers. The browser then lets go of the pages it made ahead, and of nothing else. An app with prerendering turned off, with client navigation or without pages does not send it.

Changes (Requests): with client navigation, the pages fetched ahead are dropped after a posted form is answered, after a call of the typed client or an RPC call that changes something, after a `mutation()` that worked, by `refresh()` and by a switch of language. The next click asks the server for its page.

**What to do:** call `dropPrefetched()`, new in `fyrqo/navigation`, after your own `fetch` that changes something. In document mode there is nothing to do.

Changes (Pages): an app with the typed client or a mutation loads other `client code` than before, `at most 0.1 KB more` with Brotli.
