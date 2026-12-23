---
"fyrqo": patch
---

Changes (Languages): a redirect to an address of the app that `handle` in `src/hooks.ts` throws or returns stays in the reader's language, as one of a loader or a guard does: for `/es/account`, `throw redirect('/login')` leads to `/es/login`. With `query` routing it keeps `?lang=es`, and with `i18n.translatePaths` it is the translated address. Before, the visitor came to the page in the source language.

**What to do:** where `handle` sends a reader to another language on purpose, name that one, `redirect('/en/about')`, or write the whole address, `redirect(new URL('/about', ctx.url).href)`. Otherwise it leads back to the language the reader comes from. Where it sends every visitor to one page, compare the route and not the address: `if (ctx.route.id !== '/login') throw redirect('/login')`. With `ctx.url.pathname`, which is `/es/login` there, a reader of Spanish still ends on the page in the source language.
