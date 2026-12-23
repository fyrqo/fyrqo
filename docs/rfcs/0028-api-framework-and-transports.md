# RFC 0028: Fyrqo's own API framework, in the one package, over every transport

- Start date: 2026-12-14
- Author(s): axxra
- Status: implemented (2026-12-22; accepted by the maintainer on 2026-12-22)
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
- **API only costs only the API:** when `backend.routes` (§5) leaves no page, the build has no pages, islands or
  client runtime, and the Rust server compiles without the renderer (a cargo feature). Size and memory budgets check
  it (RFC 0017).
- **Chosen at creation:** `bun create fyrqo` and `fyrqo init` ask which routes are served (all, an include list, or
  an exclude list, then the paths), plus the runtime (TS, Rust) and the transports. Flags give the same answers without questions (`--api`, `--runtime rust`).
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
| WebTransport | where the host offers it | later, over HTTP/3 (on demand) |
| gRPC, Connect | later (on demand): framing and codecs in `fyrqo/openapi`, on HTTP/2 | later: same framing over hyper and h3 |

First come HTTP/1.1, HTTP/2, WebSocket, SSE and HTTP/3 (QUIC) with TLS. gRPC/Connect and WebTransport follow when
an app needs them (the maintainer's decision).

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

### 5. What a deployment serves: the route lists, and no modes

The server is Fyrqo's in every deployment: one request handler per runtime (TS `handle()`, Rust `App::dispatch`)
runs every page and every endpoint, with the same hooks, guards, sessions, limits, request ids, metrics and traces.
Which routes a deployment serves is the project's choice, made in one place and in one way: two lists of URL path
patterns. There are no modes (`backend.mode`, `--mode` and `FYRQO_MODE` are removed); nothing is served or refused
because of a route's kind or its prefix.

- **`backend.routes.include` and `backend.routes.exclude`**, as base paths: `/api` is `/api` and every route under it
  (`/api/users`, `/api/users/1`), matched by whole segments (never `/apiary`). `*` stands for one segment anywhere
  (`/users/*/posts`); `{ path: '/about', exact: true }` matches that path alone, when a project wants it. Neither set: every route is served. `include` set: only the routes
  it matches. `exclude` set: every route but those. Both: `include` first, then `exclude` removes from what it kept.

  ```ts title="fyrqo.config.ts"
  export default defineConfig({
    backend: {
      // An API deployment: the endpoints under /api, except the internal ones. `/` is not served: it isn't listed.
      routes: { include: ['/api'], exclude: ['/api/internal'] },
    },
  })
  ```

- **A route is a page, an endpoint, or both at one URL;** the lists take or leave the URL, so both go together.
- **Removed at build:** a route the lists leave out is not in the server bundle or the Rust binary, and no page of it
  is prerendered (smaller, starts faster, nothing left to misconfigure). A request for it gets a 404, never a 403, so
  a deployment doesn't tell which routes exist elsewhere.
- **Errors follow what is served:** a deployment that serves no page has no HTML error page, so every error is JSON;
  one that serves pages answers browsers with its error pages, as today.
- **Fyrqo's own paths** (`/_fyrqo/health`, readiness, metrics, the assets of the pages that are served) are not in the
  lists. `api.base` still moves endpoints under a prefix; the lists match the URLs that result.
- **At deploy time:** `--include` / `--exclude` and `FYRQO_ROUTES_INCLUDE` / `FYRQO_ROUTES_EXCLUDE` (comma-separated
  patterns) narrow what the build serves, on both runtimes, and the static file server follows them (a prerendered
  page of a route they leave out is not sent). They never add back a route the build left out, so one build can run
  as several services (the API on one, the pages on another).
- **Chosen at creation:** `bun create fyrqo` and `fyrqo init` ask whether every route is served, only some (an
  include list) or all but some (an exclude list), and the patterns; flags answer without questions
  (`--include /api`). The answers go in the config, where they can change later. (A follow-up to the lists.)
- **Checked, not forced:** a pattern that matches no route is a build warning naming it (a typo would otherwise
  serve everything or nothing); the build goes on with the lists as written, and says how many routes it left out (`fyrqo routes`, printing
  what each pattern kept and removed, is a follow-up). Both runtimes share the matcher and its test vectors
  (`crates/fyrqo/tests/fixtures/paths.json`).
- **Migration:** a config with `backend.mode`, or a server started with `--mode`, fails with a message that names the
  lists to write instead (`mode: 'api'` → `routes.include` with the API's paths); `FYRQO_MODE` is no longer read. No alias is kept:
  one way to choose what is served.

### 7. One path rule for every option

Every option that takes a path (`routes.include` / `exclude`, route rules such as `routes: { '/blog': { revalidate,
cache } }`, `headers` rules, `rateLimit`) uses the same matcher, on both runtimes, with shared test vectors: a path is a
base that covers its sub-routes, by whole segments; `*` is one segment; `exact: true` opts out. Where several rules
apply, the most specific wins (the longer base), and a route file's own exports (`prerender`, `revalidate`, `cache`,
`rateLimit`) win over config rules. `headers` and `rateLimit` today match `/x` exactly and need `/x/*` for a subtree:
they move to base paths (`/x/*` keeps working, `*` still meaning anything below).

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
