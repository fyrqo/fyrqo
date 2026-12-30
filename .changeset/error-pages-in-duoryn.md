---
"fyrqo": minor
---

Changes (Languages): in Duoryn, the program draws the pages of errors itself: your `+404.tsx` and `+error.tsx` in their layouts, when a page throws `notFound()` or `error(403, '…')`, and for an address without a route. Until now the page ran in the program, and then again in the JavaScript, which made the error page. A page that sends a visitor away with `redirect()` beside a layout with a loader no longer needs the JavaScript either. An app without error pages gets the plain one, and a request that asks for no HTML gets JSON. The JavaScript still answers an error without a status, whose stack goes to the log, and draws an error page that is an island or has a `head` as a function, which the build names.
