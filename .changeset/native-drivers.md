---
'fyrqo': minor
---

Select a Rust storage factory with `driver: { rust: 'local_store::driver' }` on KV, database, file and named stores. Pair it with the corresponding TypeScript driver in the hooks file for development. The build checks each pairing and keeps implementation-only imports out of the native app.
