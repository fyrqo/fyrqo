---
"fyrqo": patch
---

Changes (Languages): with `i18n.translatePaths`, `revalidatePath('/news')` also drops the copies of the page at its translated address (`/es/noticias`). Before, those stayed until `revalidate` was over, while `/news` was fresh.

Changes (Languages): with `i18n.translatePaths`, a link that is written with its letters, such as `<a href="/café">`, leads to the translated address (`/es/cafeteria`), as `/caf%C3%A9` did. Before, it led to `/es/café`.

Changes (Pages): `revalidatePath()` finds a page however its address is written: `/café` or `/caf%C3%A9`, `/news/a b`, and with `trailingSlash: 'always'` also `/news/`. Before, only `/caf%C3%A9`, `/news/a%20b` and `/news` dropped a copy. The others dropped nothing, and the old page stayed until `revalidate` was over.
