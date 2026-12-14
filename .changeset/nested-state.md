---
'fyrqo': minor
---

Nested state from `fyrqo/store` (RFC 0016): `draft` for copy-on-write updates (`user.update(draft((d) => { d.address.city = 'Paris' }))`), `setIn` with type-checked paths, `merge` (deep, with `replace`, `concat` or `byKey` arrays), `upsert`, `remove` and `move`; `reactive` objects with a signal per property (arrays, `Map` and `Set` included) and `set` to write a value in property by property; `linked`, a writable value that starts again when its source changes. A store field can be a `reactive` object.
