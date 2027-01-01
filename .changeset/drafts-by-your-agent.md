---
'fyrqo': minor
---

The coding agent you are signed in to drafts your catalogs: `i18n: { ai: { include: ['src/**'], provider: { agent: 'codex' } } }`, or `'claude'` (RFC 0060). `fyrqo i18n translate` runs it in an empty folder, with the texts, notes and glossary of a batch and no file of the project, and checks its answers as those of every provider. Static sites then build without a translator. `provider: mozilla()` drafts with a translation server of your own.
