---
"fyrqo": patch
---

Changes (Languages): `i18n.ai.glossary` matches whole words. With `glossary: { Pro: false }` the right translation of "Profile" was refused, because it has no "Pro" in it, by `fyrqo i18n translate`, `import`, `approve` and the editor.

Changes (Languages): a glossary term with a translation (`invoice: 'factura'`) refuses nothing any more, as words are inflected and move in a sentence. `fyrqo i18n review` names the term where a proposal has another word, with `--json` in the field `glossary`.
