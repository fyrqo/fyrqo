---
'fyrqo': minor
---

Listening and TLS, on both runtimes (RFC 0031 §4). All of it is off unless set.

- `server.tls: true` (or `tls` without `cert` and `key`) makes a self-signed ECDSA P-256 certificate for `localhost`,
  `127.0.0.1`, `::1` and the listen hosts, keeps it in `.fyrqo/tls/` (the key readable by its owner only), and makes a
  new one when it expires (`tls.selfSignedDays`, 90) or the names change. Outside `dev` and `preview` the server says
  clients won't trust it. `cert` and `key` also take the PEM text.
- Mutual TLS: `tls: { clientCa, clientCert: 'require' | 'request' }`. The verified certificate is `ctx.tls.peer`
  (`{ subject, sans, fingerprint256, notAfter }`). Bun serves it with `node:http2`; Deno's host can't
  (`require` stops the start, `request` warns).
- `server.listen: ['0.0.0.0:3000', '[::]:3000', 'unix:/run/app.sock']`: several addresses, IPv6 and Unix sockets.
  `--port`/`--host` win over it, and it wins over `server.port`/`server.host`.
- `server.admin: { port }`: health, readiness, metrics and profile served on that port only.
- `server.proxyProtocol: true`: PROXY protocol v1 and v2 headers name the client; a connection without one is refused.

**TLS is off unless set**: no `server.tls` and no `FYRQO_TLS_CERT`/`FYRQO_TLS_KEY` means plain HTTP and `ws://`, and
a Rust build without `server.tls` leaves the TLS code out. `server.tls: false` now wins over the two variables on both
runtimes (before, setting both turned TLS on anyway); the server warns once that it ignores them. With `tls` unset,
setting both still turns TLS on.

**HTTP/3 is now opt-in** on the Rust server (`server.tls.http3` defaults to `false`). To keep it:
`tls: { cert, key, http3: true }`.
