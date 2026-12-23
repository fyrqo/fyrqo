---
"fyrqo": patch
---

Changes (Pages): the `Content-Security-Policy` that securityHeaders() writes allows `blob:` in `img-src`, for pictures that the page's own code makes, such as the preview of a file before its upload. Before, the browser refused them. A list of your own for pictures stays as you wrote it.
