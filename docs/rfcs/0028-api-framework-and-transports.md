# RFC 0028: Fyrqo's own API framework, as a package and a crate, over every transport

- Start date: 2026-12-14
- Author(s): axxra
- Status: draft
- Tracking issue:

## Summary

The API layer Fyrqo already has becomes a framework of its own: a TypeScript package (`@fyrqo/api`) and a Rust
crate (`fyrqo-api`). It covers contracts, `route()`, `implement()`, schemas, validation, problem responses, the OpenAPI
document, the typed client, hooks and codecs. Both can be used without the rest of Fyrqo, and Fyrqo is built on them:
`fyrqo/openapi` and `fyrqo/client` re-export `@fyrqo/api`, and the `fyrqo` crate depends on `fyrqo-api`. An app still
installs one package (RFC 0010).

The same contract is served over every transport an app needs, from one definition:
- HTTP/1.1, HTTP/2 and HTTP/3 (QUIC), with TLS;
- WebSocket, Server-Sent Events and WebTransport for streams and realtime;
- gRPC and the Connect protocol for service-to-service calls, with JSON or binary bodies.

Each transport is measured against RFC 0017 (latency, memory bounds) and RFC 0026 (throughput).

## Motivation

- The API code is Fyrqo's already: nothing like Hono, tRPC or axum sits underneath. But it lives inside the
  framework, so a service that only needs an API, or a non-Fyrqo frontend, has to take the whole framework.
- Today's transports are HTTP/1.1 and HTTP/2 (hyper), WebSocket and SSE. HTTP/3, WebTransport, gRPC and Connect
  are missing, and TLS is left to a proxy in front.
- One contract should not need a second definition per protocol (a `.proto` next to the schemas, a separate
  WebSocket message format).

## Detailed design

### 1. The package and the crate

- **`@fyrqo/api`** (TypeScript): `contract`, `route`, `implement`, `s` and any Standard Schema (RFC 0021), validation,
  `problem`, the OpenAPI document, `createClient`, the type helpers, `before`/`after` hooks, `ctx.defer` and the codecs.
  Web-standard only (`Request`, `Response`, streams), so it runs on every host Fyrqo runs on.
- **`fyrqo-api`** (Rust): the same contracts, validators, problem responses and codecs, and the server side of each
  transport. `crates/fyrqo` depends on it instead of holding the code itself.
- **Fyrqo uses them:** `fyrqo/openapi` and `fyrqo/client` become re-exports, and `fyrqo` depends on `@fyrqo/api`. No
  behaviour changes for an app, and an app installs only `fyrqo`.
- **Versions:** `@fyrqo/api` and `fyrqo-api` move together, like `fyrqo` and its crates.
- **Parity:** the shared vectors in `spec/fixtures` (validation messages, problem bodies, codecs) run against both.

### 2. Transports

| Transport | TS hosts | Rust server |
| --- | --- | --- |
| HTTP/1.1, HTTP/2 | every host | today (hyper) |
| HTTP/3 (QUIC) | where the host offers it (Deno, Bun when available; CDNs at the edge) | new: `quinn` + `h3` |
| TLS, ALPN | the host's | new: `rustls` (no OpenSSL), certificates reloaded without a restart |
| WebSocket, SSE | today | today |
| WebTransport | where the host offers it | new, over HTTP/3 |
| gRPC, Connect | new: framing and codecs in `@fyrqo/api`, on HTTP/2 | new: same framing over hyper and h3 |

- **One contract, every protocol.** A contract's schemas give its gRPC/Connect messages (the `.proto` is generated
  from it, never written by hand), its WebSocket and WebTransport frames, and its OpenAPI operation.
- **Codecs:** JSON by default. A binary codec (Protocol Buffers wire format, generated from the schemas) for gRPC
  and Connect, with the encoder and decoder Fyrqo's own in both runtimes.
- **The client** picks the transport per call or per client (`createClient({ transport: 'connect' })`). The
  browser uses HTTP and WebSocket/SSE/WebTransport; servers can also use gRPC.

### 3. Performance and memory safety

- **Rust:** no `unsafe` in `fyrqo-api` (`#![forbid(unsafe_code)]`). Every body, frame and message has a size
  limit, and every connection and stream has a timeout and a cap (RFC 0017). The workspace denies clippy warnings.
- **Fuzzing:** every decoder (HTTP bodies, gRPC frames, Protocol Buffers, WebSocket and WebTransport messages) gets
  a `cargo fuzz` target that runs in CI.
- **Measured:** latency (p50, p99) and memory per transport, on both runtimes, against `main` (RFC 0017
  benchmarks). A transport ships only within its budget.
- **Zero-copy where it pays:** bodies stay `Bytes` from the socket to the validator, and streams are never
  buffered whole.

### 4. What stays third-party, and why

The protocol stacks stay audited, maintained crates: tokio, hyper, `h3` and `quinn`, `rustls`, and the WebSocket
handshake. A new HTTP/2, QUIC or TLS implementation would be much less memory-safe than these and years of work to
match them. What is ours is everything above the socket: the API framework, routing, validation, codecs, framing
for gRPC and Connect, and the limits. A protocol crate is replaced only by one of ours that passes the same fuzzing
and benchmarks. On TS hosts, the host's own server does the protocols.

## Cost

- Moving the API code into its own package and crate is a refactor with no behaviour change, checked by the
  existing tests and parity.
- Each new transport adds to the Rust server's binary only when enabled (cargo features: `http3`, `tls`,
  `webtransport`, `grpc`). The TS client adds bytes only for the transports an app imports.

## Alternatives

- **Keep the API inside `fyrqo`:** simpler, but an API-only service takes the whole framework.
- **Our own HTTP/2, QUIC and TLS:** rejected, see §4.
- **Adopt an existing RPC framework (tRPC, ConnectRPC's libraries, tonic):** a second way to define an API next to
  contracts, and a dependency whose design isn't ours.

## Adoption

No change for apps: `fyrqo/openapi` and `fyrqo/client` keep working. New transports are opt-in per app
(`server.http3`, `server.tls`, `api.transports`).

## Implementation plan

1. Extract `@fyrqo/api` and `fyrqo-api` from today's code; `fyrqo` depends on them; tests and parity unchanged.
2. `rustls` TLS with ALPN, and certificate reload.
3. HTTP/3 over QUIC on the Rust server; where hosts offer it on TS.
4. gRPC and Connect framing and the binary codec, with generated `.proto` files.
5. WebTransport.
6. Fuzz targets for every decoder, latency and memory benchmarks per transport.

## Unresolved questions

- The package and crate names (`@fyrqo/api`, `fyrqo-api`).
- Whether gRPC is needed in the browser (gRPC-Web), or Connect is enough there.
