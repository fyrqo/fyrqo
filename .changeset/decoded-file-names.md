---
"fyrqo": patch
---

Changes (Languages): a prerendered page is written under the decoded name of its address, so file servers find it:
`/ar/%D8%AD%D9%88%D9%84` is `ar/حول.html`, `/tags/a%20b` is `tags/a b.html`. Before, the file had the
escapes in its name: static hosts answered 404 for it, and Fyrqo's own servers rendered the page again
for each request. This concerns translated addresses in most languages, accents, and params with a
space. Files of prerendered endpoints and link preview images (`og`) are named the same way.

**What to do:** nothing, unless a script of yours reads such files by name. A character that Windows or a
host refuses in a file name (`" # * : < > ? \ |`) keeps its escape: the static build lists these
addresses, because most static hosts can't find them.

On Cloudflare Pages, a file in `public/` with an accent or a space in its name is served as a file
again, and a page address longer than 100 characters no longer stops the deploy.
