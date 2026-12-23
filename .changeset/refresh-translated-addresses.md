---
"fyrqo": patch
---

Changes (Languages): with `i18n.translatePaths`, `revalidatePath('/news')` also drops the copies of the page at its translated address (`/es/noticias`). Before, those stayed until `revalidate` was over, while `/news` was fresh.
