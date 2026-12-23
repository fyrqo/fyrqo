---
"fyrqo": patch
---

Changes (Pages): the strict policy of `securityHeaders()` allows `blob:` in `img-src`, for pictures that the page's own code makes, such as the preview of a file before its upload. Before, the browser refused them. A list of your own for `img-src` stays as you wrote it.
