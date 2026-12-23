---
"fyrqo": patch
---

Vercel ISR (`vercelAdapter({ isr })`) stores normal pages. Before, a page that set neither `revalidate` nor `cache`
answered 503. Only `Cache-Control: private` and `no-store`, a cookie, an answer that is not HTML and a status other than
200 are refused, and the function's log names the page and the reason. Work a stored page defers runs before the function
ends.
