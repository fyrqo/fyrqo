---
'fyrqo': minor
---

`reconcile(old, next)` from `fyrqo/store` gives back `next` with every part equal to the old value kept as the old object, so equal data updates nothing and one changed item re-renders only its row (array items matched by `id`, or `key`, else by position). Stores apply it to the server's snapshot, the saved copy and other tabs' changes, and `resource()` to its results; `reconcile: false` turns it off, `reconcile: { key }` changes the field.
