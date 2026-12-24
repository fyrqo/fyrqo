---
"fyrqo": patch
---

Changes (Languages): with `i18n.routing: 'query'`, a form that sends its fields in the address (`method="get"`, or none) keeps the language of the page: it has one more, hidden field, so a search on a Spanish page asks for `/search?q=zapatos&lang=es`. Before, the browser dropped the language with the query of the form's `action`, and the results came in the language of the browser. A form that has a field of that name already, names another site in its `action` (`https://…`), or has `data-locale="off"` is left as it is.

**What to do:** write `data-locale="off"` on such a form when the endpoint it calls refuses fields that it does not know, or when its `action` is an expression that leads to another site.
