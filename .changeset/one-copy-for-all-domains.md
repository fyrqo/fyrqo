---
"fyrqo": patch
---

Changes (Hosts): on Vercel, `fyrqo build` stops when `vercelAdapter({ isr })` names pages of an app with a domain per language (`i18n.routing: 'domain'`): Vercel keeps `one copy of a page for all domains`. Before, the build passed, and the German domain showed the page in the language of `isr.origin`.

**What to do:** leave these pages out of `isr.pages`. With `revalidate` in the page, the regular function keeps a copy for each language.
