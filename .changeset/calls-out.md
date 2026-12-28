---
'fyrqo': patch
---

`fetch` in server code takes less processor time for ordinary calls: an address with a method, headers, a text body and a
signal goes out without a `Request` made first, and its answer is read with the platform's own `text()`. The limits of
`server.fetch` hold as before. A GET or HEAD with a text body now ends with the same message on every runtime.
<!-- docs: none, the behaviour the guide describes is unchanged -->
