# RFC 0036: Rust-first HTTP endpoints

- Start date: 2026-12-22
- Status: implemented (2026-12-22; accepted by the maintainer on 2026-12-22)

## Summary

`#[fyrqo::api(GET, "/items/[id]")]` publishes a public Rust function as a JSON endpoint.
Fyrqo derives the route and its input and output schemas at build time.

## Motivation

A developer maintaining a Rust service should be able to specify its HTTP and type contracts
once and call it from TypeScript, including during development.

## Detailed design

1. Scan the configured backend crate and its nested workspace members for explicitly annotated
   public functions. Plain `#[fyrqo::export]` functions stay internal. Use the existing wrapper
   ABI for addons, Wasm and native servers. No runtime registration or reflection is required.
2. Match required scalar arguments to path parameters by name. Bind `body` to the JSON payload
   on POST, PUT and PATCH. Remaining scalar arguments come from the query. `Option` makes
   a query argument optional. Accept named serde structs, vectors and nullable JSON values.
   Unsupported signatures fail during generation. See [the guide](../guide/rust-backend.md#rust-first-endpoints)
   for the supported types.
3. Group methods with the same path into a single generated endpoint module, keyed independently
   of the checkout location. Reject duplicate methods, ambiguous parameter names and competing
   `+server` modules. Route mounting, filtering, layout rules, plugins, client types, validation
   and OpenAPI use the ordinary route pipeline.
   Place an endpoint in the deepest folder of `src/routes` whose URL its path begins with, as a
   `+server.ts` there: it has that folder's layouts and parameter names. A path can name a route
   group. When another folder matches the URL and has a layout that the endpoint would not get,
   stop for a guard or a `before` hook, and warn for rules, docs or an `after` hook.
4. Successful returns are JSON with status 200. Propagate `Result::Err` through the server's
   error handling. (Statuses, the request and answers of one's own came with
   [RFC 0045](0045-what-a-server-can-end-limit-and-check.md), part 8.)

## Cost

Generation runs during the existing crate scan. Only changed server modules are written.
An API-only test checks that there are no browser inputs. The macro uses the existing dependencies.

## Alternatives

Registering a separate router in the native server would require two implementations of policy,
client typing and route selection. Hand-written TS wrappers remain available for custom protocols.

## Adoption

Use matching versions of the npm package and Rust crate. Add the attribute only to functions
intended for HTTP clients. Existing modules and ordinary Rust exports need no migration.
