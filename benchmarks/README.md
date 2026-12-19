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
| Lighthouse on `examples/basic` | CI only (`lighthouserc.json`) | At least 98 for performance and 100 for accessibility, best practices and SEO |

## Capacity

CI compares the PR with the latest stable framework tag on its base branch. It writes the table into
this file in the runner's checkout and publishes it in the job summary. The runner has read-only access
to the repository. Every row uses the same checkout's compiled server and TypeScript entry. The hosts
run sequentially, first with one worker, then with automatic worker selection.

- The loads are `/favicon.svg`, `/` and a validated JSON endpoint in `examples/basic`. The capacity run uses
  identity encoding to measure serving. The separate server comparison asks both hosts for Brotli.
- Each row starts a fresh server on a new port. This keeps connections from one route's surge from
  concentrating the next route's normal requests on a subset of workers. Both revisions use this same
  procedure. The normal and surge measurements for a row share one server.
- The clients reuse HTTP connections and send `Connection: close` on every 100th request in each
  window, including warmups. Linux assigns a connection to one worker for its lifetime. Opening new
  connections throughout the test lets workers that started later receive traffic. Connection setup
  counts toward elapsed time on both sides of the comparison.
- Each row has a warmup, 12 concurrent clients under normal load, another warmup, and 144 clients under
  pressure. Each measurement lasts two seconds. A `BUN_CONFIG_MAX_HTTP_REQUESTS` limit below the
  requested concurrency stops the run before it reports a misleading result. The benchmark uses a private
  copy of the server settings with an eight-request queue, the default CPU reserve and a 125 ms sampling
  interval.
- The comparison uses the median of three rounds. A rise above 15% in time per successful normal request
  triggers another three rounds for confirmation. A missing measure also fails.
- The p99 of successful requests must remain at or below one second. An individual request exceeding three
  seconds, a timeout, an empty success, an unexpected status, a 503 without a numeric `Retry-After` or a
  window with no successful response fails the check. The CI table counts 503s separately for normal and
  surge traffic. Zero rejections can mean the host kept up with this load.
- Linux `/proc` samples cover the host and child processes. CPU time divided by wall time and available
  CPUs must stay within five percentage points of the reserve target. Worker count must remain stable.
  End-of-window RSS growth above 48 MiB per process fails. The longer [soak test](../e2e/soak.test.ts)
  checks memory after repeated streams and aborts.

### Server capacity against `fyrqo@0.18.0`

| Server / workers / route | Release req/s | PR req/s | Normal p99 ms | Load req/s | Load p99 ms | 503s | CPU % | RSS MiB | Growth MiB | Check |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| ts (bun) 1 static | 15008 | 15267 | 2 | 15919 | 12 | 0 | 33.5 | 70.9 | 0.7 | same |
| ts (bun) 1 html | 16193 | 17203 | 3 | 17747 | 13 | 0 | 31.8 | 89.2 | 0.4 | better |
| ts (bun) 1 json | 17756 | 18873 | 2 | 18622 | 13 | 0 | 33.9 | 96.1 | 0.0 | better |
| ts (bun) auto static | 24309 | 24745 | 2 | 30222 | 11 | 409 | 67.6 | 287.7 | 0.0 | same |
| ts (bun) auto html | 19255 | 19277 | 3 | 31366 | 11 | 4766 | 68.3 | 384.0 | 15.1 | same |
| ts (bun) auto json | 12050 | 19795 | 3 | 31337 | 11 | 3747 | 70.4 | 393.3 | 16.8 | better |
| rust 1 static | 24563 | 24718 | 1 | 23264 | 8 | 0 | 39.8 | 18.6 | 0.6 | same |
| rust 1 html | 12006 | 12098 | 2 | 11594 | 16 | 0 | 27.8 | 19.2 | 0.2 | same |
| rust 1 json | 14859 | 16089 | 2 | 15415 | 14 | 0 | 32.3 | 19.5 | 0.2 | better |
| rust auto static | 31571 | 30619 | 1 | 30770 | 9 | 0 | 66.8 | 23.3 | 1.6 | same |
| rust auto html | 27216 | 26913 | 2 | 31322 | 11 | 0 | 75.6 | 24.5 | 0.4 | same |
| rust auto json | 27105 | 26368 | 2 | 30348 | 10 | 0 | 73.5 | 25.8 | 0.7 | same |

Medians, 12 normal and 144 load connections. The [CI run](https://github.com/fyrqo/fyrqo/actions/runs/50447561541/job/155658107252) compares
the 0.19.0 candidate with 0.18.0 on one runner. The load columns describe the candidate.
CPU and memory include child workers. Each 503 must supply `Retry-After`. Runner capacity
and host load vary between runs. The [previous comparison](https://github.com/fyrqo/fyrqo/blob/fyrqo%400.18.0/benchmarks/README.md#capacity)
covers the 0.18.0 candidate.
