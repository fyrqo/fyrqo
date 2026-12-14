---
'fyrqo': minor
---

`route()` (params, query, body, responses) and a route's `search` take a schema from any source (RFC 0021): `s.*`,
any Standard Schema library (Zod 4, Valibot, ArkType, Effect Schema), a JSON Schema object (TypeBox, a generated
file, or one written `as const`, typed by the new `FromSchema`), or `type<T>()` for trusted input with no
validation. A library validates its own schemas; one with Standard JSON Schema output documents them and runs on
the Rust runtime, and `api.toJsonSchema` converts the others. A portable build names any input with no JSON Schema
form instead of failing on the Rust side. Each schema's JSON Schema is built once: `parse()`, every request and
every channel message used to rebuild it.
