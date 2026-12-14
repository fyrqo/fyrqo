# RFC 0028: Fyrqo's own API framework, in the one package, over every transport

- Start date: 2026-12-14
- Author(s): axxra
- Status: draft
- Tracking issue:

## Summary

The API layer Fyrqo already has is a framework of its own and stays inside the `fyrqo` package and its crates: no
separate package or crate, so the package list stays minimal (RFC 0010). It covers contracts, `route()`,
`implement()`, schemas, validation, problem responses, the OpenAPI document, the typed client, hooks and codecs.
`bun create fyrqo` and `fyrqo init` ask whether the project is an app (pages and API) or an API only
(`backend.mode: 'api'`), and everything installs from `fyrqo`.

The same contract is served over every transport an app needs, from one definition:
- HTTP/1.1, HTTP/2 and HTTP/3 (QUIC), with TLS;
- WebSocket, Server-Sent Events and WebTransport for streams and realtime;
- gRPC and the Connect protocol for service-to-service calls, with JSON or binary bodies.

Each transport is measured against RFC 0017 (latency, memory bounds) and RFC 0026 (throughput).

## Motivation

- The API code is Fyrqo's already: nothing like Hono, tRPC or axum sits underneath. An API-only project should
  get exactly that, with nothing of the page side in its build, and choose it when the project is created.
- Today's transports are HTTP/1.1 and HTTP/2 (hyper), WebSocket and SSE. HTTP/3, WebTransport, gRPC and Connect
  are missing, and TLS is left to a proxy in front.
- One contract should not need a second definition per protocol (a `.proto` next to the schemas, a separate
  WebSocket message format).

## Detailed design

### 1. One package, an API-only choice

- **In `fyrqo`:** the API framework is the `openapi` area (`fyrqo/openapi`, `fyrqo/client`) and the Rust runtime's
  API modules. Its import rules (`scripts/areas.ts`) keep it from depending on the page side (`dom`, `compiler`'s
  island code, `store`'s client parts), so it stays a framework of its own inside the package.
- **API only costs only the API:** with `backend.mode: 'api'` the build has no pages, islands or client runtime,
  and the Rust server compiles without the renderer (a cargo feature). Size and memory budgets check it (RFC 0017).
- **Chosen at creation:** `bun create fyrqo` and `fyrqo init` ask: *App (pages and API)* or *API only*, plus the
  runtime (TS, Rust) and the transports. Flags give the same answers without questions (`--api`, `--runtime rust`).
  `fyrqo init` does the same in an existing folder. Nothing else is installed: every part comes from `fyrqo`.
- **Parity:** the shared vectors in `spec/fixtures` (validation messages, problem bodies, codecs) run against both
  runtimes.

### 2. Transports

| Transport | TS hosts | Rust server |
| --- | --- | --- |
| HTTP/1.1, HTTP/2 | every host | today (hyper) |
| HTTP/3 (QUIC) | where the host offers it (Deno, Bun when available; CDNs at the edge) | new: `quinn` + `h3` |
| TLS, ALPN | the host's | new: `rustls` (no OpenSSL), certificates reloaded without a restart |
| WebSocket, SSE | today | today |
| WebTransport | where the host offers it | new, over HTTP/3 |
| gRPC, Connect | new: framing and codecs in `fyrqo/openapi`, on HTTP/2 | new: same framing over hyper and h3 |

- **One contract, every protocol.** A contract's schemas give its gRPC/Connect messages (the `.proto` is generated
  from it, never written by hand), its WebSocket and WebTransport frames, and its OpenAPI operation.
- **Codecs:** JSON by default. A binary codec (Protocol Buffers wire format, generated from the schemas) for gRPC
  and Connect, with the encoder and decoder Fyrqo's own in both runtimes.
- **The client** picks the transport per call or per client (`createClient({ transport: 'connect' })`). The
  browser uses HTTP and WebSocket/SSE/WebTransport; servers can also use gRPC.

### 3. Performance and memory safety

- **Rust:** no `unsafe` in the API and transport code (`#![forbid(unsafe_code)]` on its modules). Every body, frame and message has a size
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

- The area rules and the API-only build are checks on code that exists; no code moves between packages.
- Each new transport adds to the Rust server's binary only when enabled (cargo features: `http3`, `tls`,
  `webtransport`, `grpc`). The TS client adds bytes only for the transports an app imports.

## Alternatives

- **A separate package and crate (`@fyrqo/api`, `fyrqo-api`):** considered and dropped. It adds a package to
  version and install, against the one-package decision; the area rules give the same separation.
- **Our own HTTP/2, QUIC and TLS:** rejected, see §4.
- **Adopt an existing RPC framework (tRPC, ConnectRPC's libraries, tonic):** a second way to define an API next to
  contracts, and a dependency whose design isn't ours.

## Adoption

No change for apps: `fyrqo/openapi` and `fyrqo/client` keep working, from the same package. New transports are opt-in per app
(`server.http3`, `server.tls`, `api.transports`).

## Implementation plan

1. The API area's import rules; the API-only build without the page side (TS and Rust), with its budgets; the
   app-or-API question in `bun create fyrqo` and `fyrqo init`.
2. `rustls` TLS with ALPN, and certificate reload.
3. HTTP/3 over QUIC on the Rust server; where hosts offer it on TS.
4. gRPC and Connect framing and the binary codec, with generated `.proto` files.
5. WebTransport.
6. Fuzz targets for every decoder, latency and memory benchmarks per transport.

## Unresolved questions

- Whether gRPC is needed in the browser (gRPC-Web), or Connect is enough there.
