# Benchmarks

What Fyrqo measures about its own speed, size and memory, and where the numbers are
([RFC 0017](../docs/rfcs/0017-performance-contract.md)). CI compares both checkouts on the same machine in alternating order.
The tables in each pull request's checks identify the baseline and machine-specific results.

| What | Run it | Where it is checked |
| --- | --- | --- |
| Client sizes, per bundle (brotli) | `bun run size` | Budgets in `packages/fyrqo/src/cli/framework-sizes.ts`; CI's main job fails over one |
| What an app that does not use a feature pays for it: nothing | `bun test packages/fyrqo/test/cli/unused.test.ts` | CI's main job |
| Reactivity: creation, wide and deep propagation, a diamond, changing dependencies, many effects, batches, keyed `For` over 1,000 and 10,000 rows | `bun run bench:reactivity`; against `main`: `bun run bench:compare` | CI's `bench` job on every PR, against its base on the same runner: fails a case more than 15% slower, and the table is in the job summary |
| Memory kept by what is made and disposed (effects, stores, resources, islands, realtime subscriptions) | `bun test packages/fyrqo/test/*/leaks.test.ts` | CI's main job: at most 16 bytes per run |
| Memory kept across client navigations, in Chromium | `bun test e2e/leaks.test.ts` | CI's e2e job |
| A server under 40,000 requests with streams and aborts, on Bun, Node and the Rust binary | `bun test e2e/soak.test.ts`; `bun run e2e:rust` | CI's e2e and Rust jobs: memory must settle |
| Server throughput, latency, memory and start-up, TS and Rust, on examples/basic | `bun run bench` (`scripts/bench.ts`); against `main`: `bun run bench:compare --suite server` | CI's `bench-server` job on every PR, against its base: fails throughput or peak memory more than 10% worse; p99 and start-up are reported |
| Throughput and overload on a static file, a rendered page and a JSON endpoint | `bun run bench:capacity` on Linux | `bench-server` runs `bun run bench:compare --suite capacity --base <release-tag> --record`. See [capacity](#capacity). |
| Lighthouse on `examples/basic` | CI only (`lighthouserc.json`) | CI's `lighthouse` job: 100 in every category |

## Capacity

CI compares the PR with the latest stable framework tag on its base branch. It writes the table into
this file in the runner's checkout and publishes it in the job summary. The runner has read-only access
to the repository. Every row uses the same checkout's compiled server and TypeScript entry. The hosts
run sequentially, first with one worker, then with automatic worker selection.

- The loads are `/favicon.svg`, `/` and a validated JSON endpoint in `examples/basic`. The capacity run uses
  identity encoding to measure serving. The separate server comparison asks both hosts for Brotli.
- Each row has a warmup, 12 concurrent clients under normal load, another warmup, and 144 clients under
  pressure. Each measurement lasts two seconds. The benchmark uses a private view of the build with an
  eight-request queue, the default CPU reserve and a 125 ms sampling interval.
- The comparison uses the median of three rounds. A rise above 15% in time per successful normal request
  triggers another three rounds for confirmation. A missing measure also fails.
- The p99 of successful requests must remain at or below one second. An individual request exceeding three
  seconds, a timeout, an empty success, an unexpected status, a 503 without a numeric `Retry-After` or a
  window with no successful response fails the check. Rejected requests are counted separately. Zero
  rejections can mean the host kept up with this load.
- Linux `/proc` samples cover the host and child processes. CPU time divided by wall time and available
  CPUs must stay within five percentage points of the reserve target. Worker count must remain stable.
  End-of-window RSS growth above 48 MiB per process fails. The longer [soak test](../e2e/soak.test.ts)
  checks memory after repeated streams and aborts.
