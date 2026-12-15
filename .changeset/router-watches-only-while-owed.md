---
'fyrqo': patch
---

The client router watches the page's size only while it still owes a scroll position (back to a place the page was not yet tall enough for), not for the page's whole life. An app whose own `ResizeObserver` changes a height no longer gets a "ResizeObserver loop completed with undelivered notifications" error in Safari and Chrome because of the router.
