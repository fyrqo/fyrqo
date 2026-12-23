---
"fyrqo": patch
---

Changes (Languages): a form post is no longer redirected to another language. The `action` of a page at `/`, and
at every path of `i18n.neutralPaths`, runs for every visitor, and the page answers in the language of
its address. `ctx.locale` there is the source language, also in an endpoint's `POST` at such a path.
To answer in the visitor's language, post to the localized address: on a Spanish page `<form
action="/">` is already written as `/es`.
