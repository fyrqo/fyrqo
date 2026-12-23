---
"fyrqo": patch
---

A schema of a library checks itself on the TypeScript runtime, so no keyword of its JSON Schema stops the app or the build any more. A Zod record, tuple, `.multipleOf()` or `.meta()` works in `params`, `query`, `body`, `search` and forms, and so do their counterparts in Valibot and ArkType. Text from a query or a form still becomes the type the schema asks for, now also inside a tuple, a nullable list and a record by name pattern.

Changes (API): for queries and forms, the messages of your schema library (Zod, Valibot, ArkType) arrive, for every field at once. Before, Fyrqo's messages by the JSON Schema came first (`Expected integer`, `Does not match …`) and could hide the library's. Defaults are filled in by the library alone.

**What to do:** if a test or a client compares such a message, give it the library's text.

**What else changes for an app**

- A text that is none of the types asked for stays refused: `?active=0` is no boolean, also with `z.coerce.boolean()`.
- A pattern with flags, such as `/^[a-z]+$/i`, is matched by the library alone, so `ABC` is no longer refused.
- With `portable: true`, or for the Rust runtime, the build still refuses such a rule. The message now lists every place with its route, field and keyword, also in channels and job payloads. Remove the rule, or set `portable: false` for an app that runs on TypeScript only.
- The Rust validator refuses `propertyNames`, `minContains`, `maxContains`, `additionalItems`, `dependencies`, `$dynamicRef` and `$recursiveRef` by name. Before, it read over them.
- A JSON Schema of your own with such a rule is refused as before, now with the place of the rule in the message. A rule that takes nothing away, such as `uniqueItems: false` or `propertyNames: { type: 'string' }`, is accepted on both runtimes.
