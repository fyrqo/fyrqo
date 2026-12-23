# RFC 0021: Schemas and types from any source

- Start date: 2026-12-11
- Author(s): axxra
- Status: implemented (2026-12-18; accepted 2026-12-11, when the maintainer approved the plan that includes it)
- Tracking issue:

## Summary

An app defines its data types once, in whatever it already uses, and Fyrqo takes them from there:
- Fyrqo's own `s.*`;
- any Standard Schema library (Zod, Valibot, ArkType, Effect Schema);
- TypeBox or any JSON Schema;
- schemas generated from an ORM or a database.

The same schema validates requests, forms, channels, stores and environment variables, documents the API, and
types every caller. Fyrqo's own `s.*` stays the default because it has no dependencies, runs the same on the Rust
runtime, and is compiled ahead of time to be the fastest.

## Motivation

- **Only `s.*` today:** `route()` reads a schema through its `toJsonSchema()` method, so an app whose types
  already live in Zod, TypeBox or its ORM has to write them again.
- **Not compiled:** validation walks the JSON Schema for each request. `Schema.parse()` and its Standard Schema
  `validate` rebuild the JSON Schema on every call.
- **No Rust rule:** there is no rule for which schemas can run on the Rust runtime, which needs JSON Schema it can
  compile.

## Detailed design

### 1. Accepted everywhere a schema goes

`route()` (params, query, body, responses), `search`, actions and forms, channel contracts, store `schema`
(RFC 0016) and `env` declarations (RFC 0015) all accept:

| Source | Example | Validated by | In the OpenAPI document | Rust runtime |
| --- | --- | --- | --- | --- |
| Fyrqo `s.*` | `s.object({ id: s.string().uuid() })` | Fyrqo, compiled ahead of time | Yes | Yes |
| JSON Schema, incl. TypeBox | `Type.Object({ id: Type.String({ format: 'uuid' }) })`, or a plain object | Fyrqo, compiled ahead of time | Yes | Yes |
| Standard Schema with JSON Schema output | Zod 4, ArkType, and Valibot through its converter | The library | Yes, from the library's JSON Schema | Yes, when the JSON Schema covers every rule |
| Standard Schema, validation only | A library or rule with no JSON Schema form (custom refinements, transforms) | The library | As `{}`, with a build warning | No: the build asks for `portable: false` on that route |
| A TypeScript type only | `type<User>()` | Not validated (trusted input only) | As `{}`, with a build warning | No |

- **Types:**
  - Standard Schema types come from `StandardSchemaV1.InferInput` and `InferOutput`.
  - JSON Schema types come from the schema itself when it's `as const`. A type-level `FromSchema` is included,
    the way TypeBox does it.
  - `type<T>()` uses `T`.
- **Getting JSON Schema:** Fyrqo asks, in order:
  1. the Standard JSON Schema interface, where the library implements it;
  2. a value that already is JSON Schema (TypeBox, generated files);
  3. `api.toJsonSchema(schema)`, a converter the app registers.
- **Libraries stay the app's choice:** Zod, TypeBox and the rest are never dependencies of Fyrqo, and nothing is
  imported unless the app uses it.

### 2. From an ORM or a database

No ORM is built in, and none is required. The docs give one recipe per common source, each tested in CI with an
example:
- Drizzle, with `drizzle-zod`, `drizzle-valibot` or `drizzle-typebox`;
- Prisma, with its schema generators;
- Kysely and plain SQL: types plus a JSON Schema file, or `type<T>()`;
- a JSON Schema or OpenAPI file from another team.

`fyrqo sync` can run the app's own generators (`types.generate: [['bunx', 'drizzle-kit', '…']]`) before writing
Fyrqo's types, so the chain stays one command, and `fyrqo dev` re-runs it when their inputs change.

### 3. Fast by default

- **Compiled ahead of time:** `fyrqo build` compiles every JSON Schema (from `s.*`, TypeBox or a library's JSON
  output) into plain validation functions in the server bundle.
  - It runs no `eval` and no `new Function` at run time, so it works on Workers and under a strict CSP.
  - In development, the interpreter is used, so changes apply at once.
- **Rust:** the same JSON Schema compiles into Rust validation code at build time, with the same messages.
  The existing parity tests cover it.
- **No rebuilding per call:** `s.*` caches its JSON Schema and compiled validator on first use, which fixes
  `parse()`.
- **Benchmarked:** validation of typical request bodies is part of RFC 0017's benchmark, compared with the
  libraries above. The target is for compiled `s.*` and JSON Schema to be the fastest option on both runtimes.

### 4. One schema, many uses

The schema written for an endpoint's body also:
- types the form that posts to it, with typed field errors;
- types the client call (RFC 0019);
- can be the store's `schema` for the saved draft (RFC 0016).

Nothing is written twice, whichever source it came from.

## Cost

- Client: nothing, unless an island validates in the browser with the schema. Then only the compiled validator
  for that schema ships, not a library or interpreter. It's measured in the size budget.
- Build: compiling the validators adds milliseconds per schema, and the results are cached.

## Alternatives

- **Only `s.*`:** forces apps to rewrite types they already have.
- **Pick one library (Zod or TypeBox) as Fyrqo's schema:**
  - a dependency for every app;
  - slower than compiled JSON Schema;
  - Zod's custom rules can't run on the Rust runtime.
- **Derive JSON Schema from TypeScript types with the TypeScript compiler:** slow, a heavy build dependency, and
  it loses validation rules. `type<T>()` covers the types-only case honestly.

## Adoption

Additive: `s.*` keeps working unchanged and gets faster.

## Implementation plan

1. Cache in `s.*`, and accept any Standard Schema and JSON Schema in `route()`, `search` and actions, with type
   tests for each source.
2. The ahead-of-time compiler for JSON Schema (TS), then Rust validation code from the same schemas, with parity
   tests.
3. The other places schemas go (channels, stores, env) as their RFCs land.
4. `types.generate`, and the recipes with tested examples.

## Decided

- **`type<T>()` is included.** It is unvalidated, says so in its docs, and is what Kysely and plain-SQL apps need.
- **Step 1 as built:** a library schema's JSON Schema comes from Standard JSON Schema
  (`~standard.jsonSchema.input`), else `api.toJsonSchema` in the config, which the build uses for the document and
  the Rust runtime. A `responses` entry is a `ResponseSpec` when it has `schema` or `contentType` (or only a
  `description`), else a schema. A body is optional when its library accepts `undefined`. Query and form strings
  are coerced by the source's JSON Schema, when it has one, before its library validates them.
- **Actions and forms as built:** a page `action` made with `implement(contract, …)` (RFC 0019) or `route(spec, …)`
  validates the post with the spec's schemas, of any source, by the same rules as `route()`: form strings coerced
  by the source's JSON Schema, then its library. Invalid input renders the page with a `400` and `form` set to
  `{ values, errors, issues }` (the fields as sent, the first message of each, every issue), typed from the body's
  input type. The spec reaches the Rust runtime as `ACTION <pattern>` in `operations.json`, and a validation-only
  schema there is a build gap like a route's (`ACTION /signup body`; `portable: false` keeps it on the TS runtime).
  Page actions are not in the OpenAPI document: they answer with HTML.
