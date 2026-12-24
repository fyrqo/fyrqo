---
"fyrqo": patch
---

Changes (Languages): with `i18n.translatePaths`, every page has the address its catalog says. One beside a page with a parameter, such as `/products/new` beside `/products/[id]`, is at `/es/productos/nuevo`. Before, links named `/es/productos/new`, and `/es/productos/nuevo` opened the product with the id `nuevo`. The pages of a catch-all route (`/docs/[...path]`) are translated with the rest of their folder: `/es/documentos/setup`. Before, that was a 404. The addresses that links named until now still open the page.
