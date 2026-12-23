---
"fyrqo": patch
---

Changes (Requests): a promise that a loader hands to its page can fail at any time without ending the server process. Before, a
`defer`red promise that failed while the loader still ran, or that the page never showed (`throw notFound()`, a layout
that redirected, a value without an `<Await>`), was an unhandled rejection. Bun, Node and Deno then ended the process,
and every other visitor's answer with it.

- `<Await error>`, the nearest `<ErrorBoundary>` or the region's fallback shows the failure, whenever it came.
- `handleError` hears a failure that the page did not show, once, with `where: 'stream'`.
- The same holds for a promise in a loader's or an action's data without `defer`, from the moment the loader returned,
  for a promise that JSX makes anew each time a region renders, and for async components beside one that throws.

**What to do:** nothing, but use `defer` for work you start before an `await` in the loader. A failure of deferred data
that you ignored on purpose now reaches `handleError`. Catch it inside: `defer(getStats().catch(() => null))`.
