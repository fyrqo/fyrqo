# @fyrqo/i18n

Translation from plain code for [Fyrqo](https://fyrqo.com), also available as `fyrqo/i18n`. Write TSX in one language; the compiler extracts its text into gettext catalogs (`src/locales/es.po`) and turns each text into a compiled lookup. Pages render in the right language on the server, in prerendered files and in islands, and `setLocale()` switches language in place, without a reload.

```tsx
import { locale, locales, plural, setLocale } from 'fyrqo/i18n'

<p>{plural(cart.count, { one: '# item in your cart', other: '# items in your cart' })}</p>
```

This package holds the small runtime (lookups, plurals, the locale signal) and the locale resolution both runtimes share. Extraction lives in `@fyrqo/compiler`, catalogs and the `fyrqo i18n` commands in the `fyrqo` CLI, and the Rust runtime renders the same bytes (`fyrqo::i18n`).

Docs: https://fyrqo.com/docs/i18n
