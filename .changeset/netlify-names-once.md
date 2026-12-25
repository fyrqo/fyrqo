---
"fyrqo": patch
---

Changes (Hosts): on Netlify the `Netlify-Vary` header names each parameter of `revalidate.query` once. A name that the list has twice, or the language parameter of `i18n.routing: 'query'` that the list has too, was in it twice.
