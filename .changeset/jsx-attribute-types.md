---
"@fyrqo/core": patch
---

JSX attribute types: a custom element that a library registers in `HTMLElementTagNameMap` takes its own attributes (`<pm-button loading>` is no longer read as `<img loading>`); every optional attribute accepts `undefined` (left out), so `exactOptionalPropertyTypes` apps can pass optional values through; and `spellcheck`, `translate`, `inputmode`, `enterkeyhint`, `autocapitalize`, `autocorrect`, `accesskey`, `nonce`, `part`, `exportparts`, `is`, `command` and `commandfor` are typed, with element attributes the list lacked (`switch`, `list`, `scope`, `headers`, `rows`, `cols`, `label`, `sandbox`, `allow`, `referrerpolicy` and more).
