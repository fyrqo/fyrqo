---
"fyrqo": minor
---

Changes (Languages): An app with `i18n` runs in a server in Duoryn. The program finds the language of each request, and answers pages, endpoints, links, redirects and prerendered files in it. Until now the option `i18n` left all routes to the JavaScript. A visitor who is sent to the page in their language, and one of a page that is not published in it, still get the answer from the JavaScript.

Changes (Servers): On Duoryn, an endpoint may end with a choice between an answer and a redirect, `return found ? json(found) : redirect('/search')`, and a loader or a `before` hook with one that has an error, `return user ? { user } : error(401)`. Each may also be the only expression of the function.

Changes (Build): A build for Duoryn says when the program is too large for the portable edition of the compiler, and that the edition for Linux takes it.
