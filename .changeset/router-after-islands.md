---
'@fyrqo/dom': patch
---

The client router listens for link clicks and form submits on `window`, after every handler on the page: a link or form an island handles itself (`preventDefault()`) is no longer navigated by the router first.
