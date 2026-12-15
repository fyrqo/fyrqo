---
'fyrqo': minor
---

Data drivers of your own (RFC 0023). Export `drivers` from `src/hooks.ts` (`satisfies Drivers`, from `fyrqo/server`):
each takes the place of the `data` option of the same name, as an object or a function called once with the host's
`env`, in `fyrqo dev`, the built server and every JS adapter. `ctx.db` gets the driver's own type, extra methods
included, from `.fyrqo/types/data.d.ts`. `data.kvs` and `data.dbs` (and `drivers.kvs` / `drivers.dbs`) add named
stores: `ctx.kvs.cache`, `ctx.dbs.analytics`, on both runtimes. `Database` gains optional `transaction(fn)`, `batch`
and `dialect`: SQLite has all three, D1 `batch` and `dialect`, on both runtimes (`transaction` compiles to Rust
later). `fyrqo/test/drivers` exports the conformance checks the built-in drivers pass (`kvConformance`,
`databaseConformance`, `fileStoreConformance`), and Rust has the same checks in `fyrqo::data::conformance`. A
driver object in `fyrqo.config.ts` is refused with where it goes. Fyrqo ships the interfaces and its built-in drivers,
not drivers for other products.
