# Benchmarks

What Fyrqo measures about its own speed, size and memory, and where the numbers are
([RFC 0017](../docs/rfcs/0017-performance-contract.md)). CI compares both checkouts on the same machine in alternating order.
The tables in each pull request's checks identify the baseline and machine-specific results.

| What | Run it | Where it is checked |
| --- | --- | --- |
| Client sizes, per bundle (brotli) | `bun run size` | Budgets in `packages/fyrqo/src/cli/framework-sizes.ts`; CI's main job fails over one |
| What an app that does not use a feature pays for it: nothing | `bun test packages/fyrqo/test/cli/unused.test.ts` | CI's main job |
| Reactivity: creation, wide and deep propagation, a diamond, changing dependencies, many effects, batches, keyed `For` over 1,000 and 10,000 rows | `bun run bench:reactivity` or `bun run bench:compare` against `main` | CI's `bench` job on affected TypeScript PRs compares against the base on the same runner. A case more than 15% slower fails. |
| Memory kept by what is made and disposed (effects, stores, resources, islands, realtime subscriptions) | `bun test packages/fyrqo/test/*/leaks.test.ts` | CI's main job: at most 16 bytes per run |
| Memory kept across client navigations, in Chromium | `bun test e2e/leaks.test.ts` | CI's e2e job |
| A server under 40,000 requests with streams and aborts, on Bun, Node and the Rust binary | `bun test e2e/soak.test.ts`; `bun run e2e:rust` | CI's e2e and Rust jobs: memory must settle |
| 200 visitors, 50 at a time, on both servers, with one process and with three | `bun test e2e/many-visitors.test.ts` | CI's visitors job: every answer is for its own visitor; afterwards nothing is open and memory is back within 2 MB |
| Server throughput, latency, memory and start-up, TS and Rust, on examples/basic | `bun run bench` or `bun run bench:compare --suite server` against `main` | CI's `bench-server` job on affected TypeScript or Rust PRs compares against the base. Throughput or peak memory more than 10% worse fails. It reports p99 and start-up separately. |
| Throughput and overload on a static file, a rendered page and a JSON endpoint | `bun run bench:capacity` on Linux | `bench-server` runs `bun run bench:compare --suite capacity --base <release-tag>`. See [capacity](#capacity). |
| Lighthouse on `examples/basic` | CI only (`lighthouserc.json`) | At least 98 for performance and 100 for accessibility, best practices and SEO |

## CI reports

Open the pull request's CI run for the comparison tables. On the run's **Summary** page, the
`bench-reactivity-<attempt>` artifact contains `reactivity.json`. The `bench-server-<attempt>`
artifact contains `server.json` and, when the capacity check ran, `capacity.json`. A completed
comparison writes its results even when a regression fails the check. An interrupted run or
failed build can have no measurements. Both jobs have read-only repository access.
[GitHub requires a signed-in reader for downloads](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts).
Artifacts expire under the repository's retention policy.

Compare the SHA-256 of each extracted JSON file with the corresponding digest in the job summary.
Use `sha256sum server.json` on Linux or `shasum -a 256 server.json` on macOS. The archive itself has
a separate digest. The comparison identifies both the actual tested checkout (`candidate`, usually
GitHub's proposed merge commit) and the submitted branch tip (`ci.pullRequestHead`). The baseline
records the ref and its resolved commit. Check these against the workflow run before using a report.

Each version 1 report includes machine and tool versions, the initial round count, the alternating
order including confirmation rounds, every numeric sample by measure, medians, ratios, thresholds,
verdicts and the overall result. To recompute the verdicts without building or loading a server, use
the comparison script from the tested checkout with the downloaded JSON.

```sh
bun -e '
  import {compare, failed, SUITES} from "./scripts/bench-compare.ts"
  const report = await Bun.file("server.json").json()
  const rows = compare(report.samples.head, report.samples.base, SUITES[report.suite])
  if (JSON.stringify(rows) !== JSON.stringify(report.rows) || failed(rows) === report.passed) process.exit(1)
  console.log(report.suite, report.passed ? "passed" : "regression")
'
```

To repeat the measurement, use a clean checkout of `candidate` containing the baseline commit,
match the report's tools and OS, and run `bun install --frozen-lockfile`. Use the reported
`suite`, `baseline.commit` and initial `rounds` values.

```sh
bun scripts/bench-compare.ts --suite <suite> --base <baseline-commit> --rounds <rounds> --report repeat.json
```

The harness adds confirmation rounds when needed. Compare ratios on one machine. Independent
runs can differ even at identical revisions. On Linux the server suites require a Rust toolchain.
The optional local flag `--record` appends the capacity table to this file.

## Capacity

CI compares the PR with the latest stable framework tag on its base branch. It publishes the table
in the job summary and the samples in the [CI reports](#ci-reports). Every row uses the same
checkout's compiled server and TypeScript entry. The hosts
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

### Server capacity against `fyrqo@0.19.0`

| Server / workers / route | Release req/s | PR req/s | Normal p99 ms | Normal 503s | Load req/s | Load p99 ms | Load 503s | CPU % | RSS MiB | Growth MiB | Check |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| ts (bun) 1 static | 6439 | 6514 | 4 | 0 | 6613 | 32 | 0 | 32.0 | 63.7 | 0.2 | same |
| ts (bun) 1 html | 8688 | 8999 | 4 | 0 | 9285 | 28 | 0 | 30.5 | 85.4 | 0.4 | same |
| ts (bun) 1 json | 8699 | 8530 | 4 | 0 | 9170 | 26 | 0 | 32.2 | 84.8 | 0.1 | same |
| ts (bun) auto static | 12093 | 12358 | 3 | 0 | 14088 | 21 | 2712 | 70.3 | 290.7 | 0.0 | same |
| ts (bun) auto html | 12469 | 12703 | 3 | 0 | 16525 | 19 | 1023 | 66.4 | 368.7 | 4.7 | same |
| ts (bun) auto json | 11660 | 11400 | 4 | 0 | 15487 | 20 | 2029 | 69.3 | 333.1 | 0.0 | same |
| rust 1 static | 16444 | 16202 | 2 | 0 | 15769 | 13 | 0 | 42.2 | 18.7 | 0.5 | same |
| rust 1 html | 8003 | 8007 | 2 | 0 | 7748 | 23 | 0 | 27.5 | 18.5 | 0.1 | same |
| rust 1 json | 10325 | 10265 | 2 | 0 | 9832 | 22 | 0 | 31.3 | 18.5 | 0.5 | same |
| rust auto static | 18938 | 18743 | 2 | 0 | 17945 | 16 | 0 | 63.3 | 22.7 | 1.4 | same |
| rust auto html | 16651 | 16573 | 2 | 0 | 19041 | 16 | 0 | 72.3 | 20.3 | 0.7 | same |
| rust auto json | 16071 | 16552 | 2 | 0 | 18576 | 17 | 0 | 70.9 | 22.1 | 0.4 | same |

Medians from the [CI run](https://github.com/fyrqo/fyrqo/actions/runs/50474496572/job/155742814741) comparing the
0.19.1 candidate and 0.19.0 on the same machine. Both revisions used a fresh server for each route
and the connection reuse policy above.
Throughput counts successful requests. The latency, 503 and resource columns describe the candidate.
CPU and memory include child workers. Every 503 must supply `Retry-After`. Hosts vary between runs.
The [previous comparison](https://github.com/fyrqo/fyrqo/blob/fyrqo%400.19.0/benchmarks/README.md#capacity)
used a single host for consecutive routes and compared the 0.19.0 candidate with 0.18.0.

## Transport checks

`bun benchmarks/transports.ts 256` reports p50 and p99 milliseconds and the highest sampled
process RSS in bytes. Run one variant in a fresh process for memory comparisons, for example
`bun benchmarks/transports.ts 256 webtransport`. Choose 1–10000 sequential requests. Each
variant checks every response and excludes the first round trip from its timings.

| Variant | Measured work |
| --- | --- |
| `json`, `proto`, `grpc` | Connect JSON, Connect Protobuf and unary gRPC request handling in process, including validation and response bytes |
| `websocket`, `sse` | Typed client RPC over a Bun loopback server, including SSE's separate POST |
| `webtransport` | Typed client RPC through an accepted bidirectional Web Stream and the app handler |

Rust's corresponding opt-in tests run once per process with
`cargo test --release -p fyrqo-server --test transports measure_transports -- --ignored --nocapture`
and `cargo test --release -p fyrqo-server --lib measure_webtransport -- --ignored --nocapture`.
They report nanoseconds and, on Linux, process peak RSS. The Rust measurements cover the
channel JSON dispatcher shared by WebSocket and SSE, unary handlers and a duplex WebTransport
stream. The TS and Rust harnesses use different payloads. Compare the same command on the same
machine and runtime across revisions. Stream measurements exclude DNS, TLS, QUIC and the
WebTransport handshake. For full HTTP server comparisons use the server suite above.

Ordinary tests on both runtimes check bounded malformed and valid messages, including
truncation at byte boundaries. These fixtures are deterministic and dependency-free.
Coverage-guided `cargo fuzz` and network-level performance budgets are separate work.
