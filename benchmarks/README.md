# Benchmarks

Reproducible, scripted benchmarks only. No hand-copied numbers.

## Measured today (`bun run size`, `fyrqo build`)

| What | brotli |
| --- | --- |
| Full client runtime (`@fyrqo/core` + `@fyrqo/dom`, every export) | ~2.4 KB |
| Island loader (inlined, pages with islands only) | ~0.7 KB |
| Counter island including the runtime it uses | ~1.5 KB |
| Static page | 0 KB JS |

Lighthouse (mobile, Slow 4G emulation) on `examples/basic` `/` and `/counter`: 100 / 100 / 100 / 100. CI enforces this in `.github/workflows/lighthouse.yml`.

## Planned

- **Size**: the same TodoMVC built in Fyrqo and in other frameworks, comparing total JS shipped.
- **Web vitals**: LCP, INP and CLS across a matrix of throttling profiles, collected with Lighthouse CI.
- **SSR throughput**: requests per second for a 1,000-row table on Bun, Node and Workers (miniflare).
- **Reactivity**: the js-reactivity-benchmark suite.

Each benchmark gets a script under `benchmarks/<name>/` and a CI job that publishes results.
