# RFC 0058: Rows of a batch

- Start date: 2026-12-31
- Author(s): axxra
- Status: implemented (2027-01-01; accepted on 2026-12-31)

## Summary

Each result of `ctx.db.batch()` has `rows`: those of a `SELECT` or a `RETURNING`, else an empty list.

## Motivation

A page that needs three lists asks the database three times. On D1 each of them is a trip over the network. D1's own batch
gives the rows of every statement, and `ctx.db` dropped them, so apps used the binding of the host instead.

## Design

- `BatchResult<Row>` is `RunResult` with `rows: Row[]`.
- `batch<[Order, Count]>(statements)` names the rows of each statement in order. Without it, a row is
  `Record<string, unknown>`, as with `query`. As there, the types are the app's word: nothing checks them.
- A statement runs once. SQLite says afterwards what it changed, so an `INSERT … RETURNING` has `changes` and `rows`.
- The values and the order of columns are those of `query`.
- The same on the JavaScript and Rust drivers for SQLite and D1. The checks for drivers (`databaseConformance`) ask for it.

## Drawbacks

A driver of your own that has `batch` has to give `rows`, else it no longer has the type `Database`.

## Alternatives

- A second method, `queries()`: two ways to send several statements, and none for a write followed by a read.
- `rows` that may be missing: each reader would need `?? []` for a case that no driver of Fyrqo has.
