---
'fyrqo': patch
---

A client that disconnects mid-request is no longer reported as an application error: the abort of
`ctx.request.signal`, or an `AbortError` from work made with it, reaches neither `handleError` nor the error log
(`fyrqo dev` prints one quiet line), and the unread answer is a 499. Other errors are reported as before, even
after the client left. The Rust server already ends the handler with the connection and reports nothing.
