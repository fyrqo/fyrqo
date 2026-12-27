---
'fyrqo': patch
---

A refactor that only renames a slot of a message keeps its translations. `{props.minutes + 0} min read` is `{0} min read`, and as `{props.minutes}` it is `{minutes} min read`: `fyrqo i18n extract` now writes the new name into each translation and leaves an approved one approved. Other words, another number of slots or another order still need a look.
