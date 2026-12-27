---
'fyrqo': patch
---

`locale()` of `fyrqo/i18n` is `ctx.locale` in all code of a request. It gave the source language in `head`, loaders, actions, endpoints and hooks, so a helper that uses it wrote the title of a translated page in the wrong language. The same holds for `formatLocale()`, `localesFor()`, `resolveMessage()` and `plural()` there.

Without `i18n`, `locale()` gives the language of the app (`app.lang`, or `en`). It gave an empty text, which `Intl` refuses.

Changes (Languages): text that code outside of components takes from `fyrqo/i18n` is in the visitor's language now, also in a loader or an endpoint.

Changes (Pages): an app with islands loads other `client code` for it, `at most 0.1 KB more` with Brotli.
