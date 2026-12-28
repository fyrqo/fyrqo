# RFC 0026: Server capacity: every core, with room left to breathe

- Start date: 2026-12-12
- Author(s): axxra
- Status: implemented (2026-12-14). As decided by the maintainer: the server never refuses to start for a choice
  (state split across TypeScript workers, a count the platform can't follow, an option a serverless adapter ignores
  is a warning, and it starts). See the [CI measurements](../../benchmarks/README.md#capacity) for both runtimes at one worker and automatic worker selection.
- Tracking issue:

## Summary

A Fyrqo server uses the machine it runs on: all the cores it is given, on both runtimes. It also leaves a part of
the machine free, 10% by default, so a traffic peak slows the answers down instead of freezing the host. When it
is full it says so (`503` with `Retry-After`) instead of taking more than it can finish.

## Motivation

- **The Rust server** already runs on one thread per core (tokio's multi-thread runtime, built with its defaults in
  `crates/fyrqo-server`). Nothing bounds how much work it accepts: under overload every core is at 100%, the
  queue of accepted connections grows, memory follows, and the machine stops answering SSH and health checks.
- **The TypeScript server** (Bun, Node, Deno) runs JavaScript on one thread. On an 8-core machine it uses one core
  and leaves seven idle. There is no option to start more.
- Neither says what throughput to expect, and nothing in CI would notice it halving.

## Detailed design

### Options

New defaults in `packages/fyrqo/src/config/defaults.ts`, under `server`:

| Option | Default | Meaning |
| --- | --- | --- |
| `server.workers` | `'auto'` | How many run requests in parallel. Rust: worker threads. TypeScript: processes sharing the port. A number sets it; `1` is today's TypeScript behaviour |
| `server.reserve` | `0.1` | The part of the machine's CPU the server leaves free. `0` turns the reserve off |
| `server.queue` | `1024` | Requests that may wait for a free slot when the server is at its limit. Past it: `503` with `Retry-After: 1` |

`'auto'` is the number of cores the process may use (`available_parallelism`, which follows a container's CPU
limit), all of them: the reserve is kept by admission, below, not by leaving a core unused, because on a 2-core
or 4-core machine one core is far more than 10%.

### The reserve

Every second the server measures the CPU time its own process used (all threads, or all worker processes) against
what the machine has. While that share is above `1 - reserve`:

- a new request waits in the queue instead of starting;
- requests already running are never interrupted;
- health and readiness paths are answered at once, so an orchestrator still sees a live server;
- when the queue is full, the request is refused with `503` and `Retry-After`, and counted (a metric, RFC 0018).

A TypeScript worker runs quick requests one after the other, so a limit on those that run does not hold them back. It
rests between them instead, for the part of the time that the measured share asks for. The thread sleeps for half a
millisecond to a whole one each time. A rest with a timer leaves the event loop with nothing to do: then the runtime
tidies up its memory, and the next requests pay for it. The processes of a server tell each other
through the supervisor what they use, and compare the sum: one with more to do than the others may use what they leave.

The Rust server does the same with one worker at a time: near the target it reads the CPU time of the process every
millisecond or two, and when that is ahead of the target, a worker that is about to start a request sleeps first for a
fifth of a millisecond. The other workers go on. Of requests that take some microseconds a limit lets in either too few or
too many, and each one that waits costs a wake-up of another thread. When the process is ahead for more than 50
milliseconds all the same, those that run are too long for naps, and then the limit on those that run follows the measured
share.

Below the limit, nothing waits: the check is one atomic read per request. The limit applies to work the server
starts; it can't stop another process on the machine from using the rest.

### The Rust server

- `workers` sets tokio's worker threads.
- Connections are accepted and served on all workers, as today. No thread per request.
- The admission check sits in `host.rs`, before the app is called.

### The TypeScript server

- `fyrqo preview` and the Bun and Node adapters start `workers` processes that share the port (`reusePort` on Bun,
  `node:cluster` on Node, Deno's own parallel serving). One process supervises: it restarts a worker that
  dies and stops them together on a signal.
- Where the platform doesn't spread connections over processes that share a port (Bun on macOS and Windows
  today), `'auto'` is `1` and a number above 1 is
  refused at start with the reason.
- **What is per process, and says so:** `ctx.kv`'s memory driver, rate limits and realtime
  channels live in one worker each. With more than one worker the start check requires a shared driver for the
  ones the app uses (SQLite or Redis/Valkey, RFC 0018 and RFC 0023), or `workers: 1`. Nothing is silently split.
- **What the workers tell each other**, through the supervisor: `revalidatePath()` and `revalidateTag()` drop the
  copies of all workers before they return, and a change in an `app` store (RFC 0016) reaches all, also a worker that
  starts later. Nothing to set up. Other machines need the app's broker.

### Serverless hosts

Cloudflare Workers, Vercel, Netlify and AWS Lambda scale by starting more instances. The three options are ignored
there, and the config check says so when one is set for such an adapter.

### What CI measures

`scripts/bench.ts` (RFC 0017) gains a server run on `examples/basic`, both runtimes:

- requests a second for a static file, a server-rendered page and a JSON endpoint, at 1 worker and at `'auto'`;
- the same under overload (more load than the machine can serve): CPU share stays under `1 - reserve`, memory stays
  flat, the 99th percentile of the answered requests stays bounded, and the rest are `503`s, not time-outs.

The numbers are written to `benchmarks/README.md` by CI, and a run that falls more than a set margin below the
last release fails.

## Cost

- **Throughput at the limit:** up to `reserve` of the machine is left unused under full load. That is the point,
  and `reserve: 0` gives it back.
- **The check:** one atomic read per request, one measurement a second.
- **TypeScript workers:** memory per process (the app is loaded once in each).
- **Dependencies:** none. CPU time comes from the operating system (`getrusage`, `/proc`), behind a small module
  with a fallback that turns the reserve off, with a warning, where it can't be read.

## Alternatives

- **Leave a core free** (workers = cores − 1): 50% of a 2-core machine, 12.5% of an 8-core one, and it does nothing
  about memory or queue growth.
- **A fixed cap on requests in flight:** simple, but the right number depends on the app and the machine; a
  measured CPU share adapts by itself. `server.queue` is the fixed part that remains.
- **Leave it to the proxy or the orchestrator:** many Fyrqo servers run on one small machine with nothing in front.

## Adoption

- The Rust server behaves as today below 90% CPU. Above it, requests wait where they used to pile up.
- The TypeScript server starts as many workers as it has cores where the platform allows it. An app that keeps
  state in memory is told at start to choose a shared driver or `workers: 1`. This is a behaviour change, so it
  goes in a minor release with a line in the upgrade notes.

## Implementation plan

1. The benchmark first: today's numbers for both runtimes, so every later step is measured against them.
2. Rust: `workers`, CPU measurement, admission and the queue, the `503`, tests under overload.
3. TypeScript: the supervisor and workers for Bun and Node, then Deno; the start check for per-process state.
4. Config options, the generated config table, the guide (`deployment.md`: sizing, what the reserve does, what a
   `503` from it means).
5. CI: the benchmark job and its regression margin.

## Unresolved questions

- Should the reserve also watch memory (refuse new work when the machine is short), or is that RFC 0017's bounds?
- The regression margin for the benchmark on shared CI machines, whose speed varies from run to run.
- Realtime with more than one TypeScript worker (resolved): workers share channel rooms through `drivers.pubsub`
  (RFC 0016); without one, the start warning says each worker keeps its own, and how to share them.
