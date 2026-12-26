# RFC 0030: Server language targets

- Start date: 2026-12-22
- Author(s): axxra
- Status: implemented (2026-12-27, experimental; accepted by the maintainer on 2026-12-22). [RFC 0046](0046-compile-targets.md) has the design of the target

## Decision

TypeScript and Rust are the current server targets. Duoryn is the only
additional server language target planned. This decision reserves the scope of future work.
It does not enable new values in the CLI or config.

A service chooses its runtime in its own configuration and inherits the project's defaults.
Use the same service selection, route filters, plugin ordering, resource limits and deployment
commands for future runtimes. A separate list of builds would duplicate that configuration.
Framework code, generated types and docs must reject a target until it is implemented.

## Qualification

Each new target needs an executable end-to-end example, a documented portable subset and
diagnostics with source locations for unsupported language features. Run conformance fixtures
against the released targets for request handling, HTML and escaping, serialization, streaming,
cancellation, errors, state handoff and startup and shutdown. Measure binary or package size,
cold start, steady memory, throughput and tail latency with the same workload. Exercise both
an API-only service and server-rendered pages in CI before advertising support.

## Platform boundary

A deployment adapter packages a supported runtime for its host. An adapter does not require a
new language backend. Desktop, Android and iOS continue to use Tauri. Building native mobile
front ends in another language is outside this decision.
