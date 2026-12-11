---
'fyrqo': minor
---

Reader preferences (`preference()`) are mirrored to the `localStorage` key `fyrqo-prefs`, no longer `fyrqo:prefs`. A persisted store named `prefs` saves under `fyrqo:prefs` too, and each save erased the reader's preferences, so a prerendered page fell back to the defaults.

On a statically hosted site, a reader's saved preferences are read from the new key, so they start from the defaults once. To keep the old key, set `preferences: { storageKey: 'fyrqo:prefs' }`. Sites that render on a server are not affected: they read the cookie.
