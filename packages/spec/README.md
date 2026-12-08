# @fyrqo/spec

The single source of truth for what crosses between Fyrqo's TypeScript build and its two
runtimes: `options.json`, `manifest.json`, `serve.json`, `operations.json`, `channels.json`,
and the realtime frames.

The definitions in `defs/` (written with `s` from `@fyrqo/openapi`) generate, together:

- `src/types.ts`: the TypeScript types (this package)
- `schema.json`: JSON Schema 2020-12 (`@fyrqo/spec/schema.json`)
- `crates/fyrqo/src/spec.rs` and `crates/fyrqo-server/src/spec.rs`: the serde types

Change a definition, run `bun run gen`, and both runtimes see the change in one commit; CI fails
if a generated file is stale. Behaviour that types can't capture is covered by the parity tests.
