---
"fyrqo": patch
---

Changes (API): the typed client says what arrives. The data of `json()` was typed as on the server, so `createdAt: Date` compiled as a `Date` in the browser, where it is a string. Now a `Date` is a `string` in the client's types, a `Map` or a `Set` is `{}`, a function is `undefined`, and a `bigint`, which JSON cannot carry, is `never`. An `undefined` in a list, as `ids.map((id) => users.get(id))` can give, is `null` there. An answer with a schema in `route()`'s `responses` keeps the schema's type.

**What to do:** where the type check now fails, the code used a value that was never there: write `new Date(order.createdAt)`.

Changes (Pages): `fyrqo dev` warns of a `Date`, a `Map` or a `Set` anywhere in the props of an island, with its path (`data.rows[1].due`). It named only a `Map` or a `Set` passed directly.
