# RFC 0025: Outbound HTTP in portable code

- Start date: 2026-12-12
- Author(s): axxra
- Status: implemented (2026-12-14; the maintainer asked for it on 2026-12-12, with the standard and throughput requirements below)
- Tracking issue:

## Summary

A loader, an action or an endpoint that calls `fetch()` builds for both runtimes. Today the default build stops at
the call, because the Rust runtime has no HTTP client. This RFC makes a bounded form of the global `fetch` part of
the portable subset, and gives each Rust host its own way to carry it out.

## Motivation

Calling another service from a loader is the first thing a server-rendered app does: a CMS, a payment provider, an
internal API. The GPT audit of 2026-12-11 (finding 34) found that this fails the default build, and that the
message recommended `ctx.fetch`, which doesn't exist. The message is fixed (it names a `rust:` function, or
`portable: false`), but both ways out cost something:

- a `rust:` function means writing Rust and choosing an HTTP client for one request;
- `portable: false` gives up the Rust runtime for the whole app.

## Detailed design

### What portable code may write

The global `fetch`, awaited, with a literal options object. No new name on `ctx`.

```ts
export async function loader(ctx: RequestContext<'/blog/[slug]'>) {
  const slug = encodeURIComponent(ctx.params.slug)
  const res = await fetch(`${ctx.platform.env.CMS_URL}/posts/${slug}`, {
    method: 'GET',
    headers: { authorization: `Bearer ${ctx.platform.env.CMS_TOKEN}` },
    signal: ctx.request.signal,
  })
  if (!res.ok) throw error(res.status === 404 ? 404 : 502)
  return { post: await res.json() }
}
```

- **Request:** `method`, `headers` (an object literal), `body` (a string, or `JSON.stringify(…)`), `signal`.
- **Response:** `ok`, `status`, `statusText`, `headers.get(name)`, `await res.text()`, `await res.json()`.
- **Stops the build, with a message that names the alternative:** a `Request` object, `FormData` or binary
  bodies, `res.body` (streams), `res.arrayBuffer()`, `res.blob()`, `res.clone()`, `redirect: 'manual'`.

The TypeScript runtime keeps the platform's `fetch` and gains the same limits, so a request that is refused on one
runtime is refused on the other.

### The standard it follows

The supported forms behave as the Fetch standard says, in the server profile that WinterTC's Minimum Common Web
API describes (the same one Bun, Node, Deno and Workers follow): redirects are followed, there is no cookie jar and
no CORS, a body is read once, `signal` aborts the exchange. A form outside the subset stops the build; nothing is
accepted and then done differently. The parity fixture compares both runtimes on the real responses.

### Throughput

Outbound calls are the slowest thing most loaders do, so the client is built for many of them at once:

- **One client per process, shared by every request**, with a keep-alive connection pool per host. A loader never
  pays for a new TCP and TLS handshake when a connection is free.
- **HTTP/2 when the other side offers it** (ALPN), so many requests share one connection; HTTP/1.1 otherwise.
- **Concurrent calls.** `await Promise.all([fetch(a), fetch(b)])` runs the requests at the same time on both
  runtimes. The Rust translator doesn't accept `Promise.all` today; this RFC adds it for arrays of awaited calls.
- **It runs on the server's worker threads** (RFC 0026): no thread per request, no blocking call.
- **Bounded on purpose:** connections per host are capped, so a slow upstream can't take every connection and
  every byte of memory with it. Past the cap a call waits its turn, inside its timeout.

### Limits

New defaults in `packages/fyrqo/src/config/defaults.ts`, under `server.fetch`:

| Option | Default | What it bounds |
| --- | --- | --- |
| `timeoutMs` | 10 000 | The whole exchange, unless the caller's `signal` ends it sooner |
| `responseBytes` | 5 MB | What `text()` and `json()` read into memory |
| `redirects` | 5 | Followed redirects |
| `connectionsPerHost` | 0 (no limit; 64 until 0.32) | Open connections to one host; further calls wait |
| `idlePerHost` | 65 535 (16 until 0.32) | Idle connections kept for reuse |
| `idleMs` | 90 000 | How long an idle connection is kept |

A request to a private or loopback address is not refused by default. An `allow` list of hosts is an option, off
by default, for apps that build URLs from input.

### The Rust runtime

`fetch` becomes a method of the `Platform` trait (`crates/fyrqo/src/platform.rs`), next to `sleep` and
`wait_until`. The core `fyrqo` crate gets no HTTP dependency, and each host carries the request out its own way:

| Host | Client |
| --- | --- |
| `fyrqo-server` (native) | `hyper`'s client with `hyper-rustls`, behind a cargo feature that is on by default |
| `fyrqo-worker` (Cloudflare) | `worker::Fetch`: no TLS crate, no size cost |
| Node-API addon | the native client, on napi's tokio runtime |
| `fyrqo-tauri` | the native client |

A host without a client (a custom `Platform`) returns an error that says so; the default method does that.

## Cost

- **Binary size:** measured on the `examples/basic` release binary (2026-12-14, x86_64 Linux): 13.98 MB without
  the client, 19.08 MB with it (11.15 and 15.48 MB stripped), so about 5 MB, more than the 1 to 2 MB expected:
  `aws-lc-rs` is most of it. An app that also serves `server.tls` already has that crypto library, and pays less.
  `fyrqo build` puts the client in only when the compiled app calls `fetch`.
- **Dependencies:** `hyper-rustls`, `rustls` and a certificate store (`webpki-roots` or the system's), all
  optional. They go through the dependency review of RFC 0013.
- **Client bytes:** none. This is server code.

## Alternatives

- **`ctx.fetch`:** a second name for the same thing, which the browser and tests don't have. The limits can apply
  to the global `fetch` in server code without a new name.
- **`reqwest`:** more complete (decompression, proxies, cookies) and larger. The portable subset doesn't need
  those.
- **`ureq`:** small, but blocking: every request would take a thread from the blocking pool.
- **Leave it to `rust:` functions:** what works today. It keeps the default build failing on the most common
  server task.

## Adoption

Nothing changes for code that builds today. Code that used a `rust:` function for one request can move back to
`fetch`. The guide's "Outbound HTTP" paragraph in `docs/guide/rust-backend.md` becomes a section.

## Implementation plan

1. Measure: the native client behind a feature, binary size with and without it.
2. `Platform::fetch`, the native and Workers implementations, the limits in `defaults.ts`.
3. The emitter: the accepted request and response forms, and a diagnostic for each refused one.
4. The TypeScript runtime applies the same limits.
5. Benchmark (`scripts/bench.ts`): a loader that makes one call and one that makes eight at once, against a local
   server, on both runtimes: requests a second, and that connections are reused.
6. Parity fixture: an endpoint that calls a local test server (status, headers, JSON, a timeout, a body over the
   limit, a redirect chain), compared across both runtimes.
7. Docs: the guide section, the config table (generated).

## Unresolved questions

- The Wasm build drives futures with `futures_executor::block_on`, which can't wait for a host's fetch. Does it
  get its own answer, or does `fetch` stay a build error for that target?
- Certificates: bundled roots (the same on every machine) or the system's store (follows the machine's policy)?
- Should a request to a private address be refused by default in production?

### As implemented

- **Wasm `rust:` exports:** no client. Compiled TS never runs there (the exports are Rust functions called from
  TS), so `Platform::fetch` keeps its default answer, an error that names the missing client.
- **Certificates:** Mozilla's roots, bundled (`webpki-roots`): the same on every machine, and a binary in a scratch
  container works. `Client::with_tls` takes a `rustls::ClientConfig` of the host's own (a private CA).
- **Private addresses:** not refused, as the design says; `server.fetch.allow` is the protection, checked on every
  redirect too.
- **Other options on the TypeScript runtime:** each goes to the platform's `fetch`, for every request of the call:
  the standard's, and the host's own (`proxy`, `tls`, `unix`, `dispatcher`, `cf`). `redirect: 'manual'` and `'error'`
  are one request, which the platform answers. `integrity` is checked on the last answer, also where the platform
  ignores it. The Rust build refuses all of these.
- **The cargo feature:** `fetch` in `fyrqo-server`, which `fyrqo build` turns on when the compiled app calls `fetch`
  (an app that doesn't carries no TLS client); `fyrqo-tauri` has it on by default, since a Tauri app's manifest is
  its own.
- **The Node-API addon:** runs `rust:` functions, not compiled TS; a loader's `fetch` there is the TS runtime's.
