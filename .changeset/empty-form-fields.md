---
"fyrqo": patch
---

Changes (Requests): a visitor can clear an optional field of a form again. An empty control becomes `null` when the field's schema allows `null`, on both runtimes. Before, it was left out, so an update kept the old value.

**What to do:** to keep the stored value when a field is empty, take `.nullable()` off the field or check for `null`. Optional fields without `null` are left out as before, and an empty file picker still means no new file.

- A field whose schema is a `$ref` to plain text keeps an empty text as its value, as a field with that schema written out does. Before, it was left out.
- A list reads repeated controls and query values however its schema is written: also one that may be `null`, `anyOf` (as Zod does) or `oneOf` of lists, or behind a `$ref`.
- Empty controls between those of an optional list are skipped, and an empty control after a filled one of the same name is ignored. The Rust runtime did this already.
- The Rust runtime refuses an unknown field of a strict object also when it is empty, as the TypeScript runtime does.
