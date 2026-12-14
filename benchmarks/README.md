# Benchmarks

What Fyrqo measures about its own speed, size and memory, and where the numbers are
([RFC 0017](../docs/rfcs/0017-performance-contract.md)). This file holds no numbers: each one comes from a script, on
the machine that ran it, and the checks compare runs on one machine rather than against a figure written down here.

| What | Run it | Where it is checked |
| --- | --- | --- |
| Client sizes, per bundle (brotli) | `bun run size` | Budgets in `packages/fyrqo/src/cli/framework-sizes.ts`; CI's main job fails over one |
| What an app that does not use a feature pays for it: nothing | `bun test packages/fyrqo/test/cli/unused.test.ts` | CI's main job |
| Reactivity: creation, wide and deep propagation, a diamond, changing dependencies, many effects, batches, keyed `For` over 1,000 and 10,000 rows | `bun run bench:reactivity`; against `main`: `bun run bench:compare` | CI's `bench` job on every PR, against its base on the same runner: fails a case more than 15% slower, and the table is in the job summary |
| Memory kept by what is made and disposed (effects, stores, resources, islands, realtime subscriptions) | `bun test packages/fyrqo/test/*/leaks.test.ts` | CI's main job: at most 16 bytes per run |
| Memory kept across client navigations, in Chromium | `bun test e2e/leaks.test.ts` | CI's e2e job |
| A server under 40,000 requests with streams and aborts, on Bun, Node and the Rust binary | `bun test e2e/soak.test.ts`; `bun run e2e:rust` | CI's e2e and Rust jobs: memory must settle |
| Server throughput, latency, memory and start-up, TS and Rust, on examples/basic | `bun run bench` (`scripts/bench.ts`); against `main`: `bun run bench:compare --suite server` | CI's `bench-server` job on every PR, against its base: fails throughput or peak memory more than 10% worse; p99 and start-up are reported |
| Lighthouse on `examples/basic` | CI only (`lighthouserc.json`) | CI's `lighthouse` job: 100 in every category |
