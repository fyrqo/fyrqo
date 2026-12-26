---
"fyrqo": patch
---

`fyrqo/test/dom`: a request with a form, a file or a `Blob` as its body reaches the app in a test that also has a DOM. The DOM's own `FormData`, `File` and `Blob` replaced those of Bun there, and Bun sent `[object Object]` or `[object Blob]`. A form of the page and its file inputs work as before.
